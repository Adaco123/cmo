import hashlib
import hmac
import os
import random
import threading
import time

from flask import Blueprint, current_app, request
from flask_jwt_extended import current_user, jwt_required

from app.db import db
from app.ia.cliente_openai import consultar_openai
from app.whatsapp import agenda, cliente
from app.whatsapp.contexto import buscar_paciente, construir_contexto, texto_receta, ultima_receta
from app.whatsapp.info_consultorio import (
    DURACION_CITA_MIN, INFO_CONSULTORIO, NOMBRE_CONSULTORIO,
)
from app.whatsapp.models import RecordatorioCita, SolicitudCita  # noqa: F401  (para que db.create_all las vea)
from app.whatsapp.utils import (
    MemoriaConversacion, es_saludo, extraer_marcador, extraer_solicitud, habla_de_citas,
    pide_medicamentos, saludo_formal,
)

whatsapp_bp = Blueprint("whatsapp", __name__)

MAX_PROCESADOS = 5000
MENSAJE_SIN_IDENTIFICAR = (
    "Por su seguridad, solo puedo darle información de recetas si este número de WhatsApp "
    "está registrado en su ficha de paciente. El personal del consultorio le ayudará con su consulta."
)
MENSAJE_SIN_RECETA = "No encuentro recetas registradas a su nombre. El personal del consultorio puede ayudarle."
MENSAJE_ERROR = (
    "Disculpe, en este momento no puedo responderle. "
    "El personal del consultorio le atenderá en cuanto pueda."
)

PROMPT = (
    f"Eres quien atiende el WhatsApp del consultorio {NOMBRE_CONSULTORIO}, en Oruro.\n\n"
    "ESTILO: conversa como una recepcionista amable y cercana, no como un formulario. Frases cortas y naturales, "
    "un tema por mensaje, sin listas ni viñetas (salvo para pasar varios precios), sin Markdown. "
    "Trata al paciente de usted. Varía tus expresiones ('con gusto', 'claro que sí', 'perfecto', 'entiendo'); "
    "no repitas el nombre del consultorio ni te presentes en cada mensaje. A lo sumo un emoji ocasional. "
    "Si te preguntan directamente si eres una persona o un robot, responde con sinceridad que eres el "
    "asistente virtual del consultorio.\n\n"
    "QUÉ PUEDES HACER: informar sobre el consultorio y los precios, contar al paciente sus citas próximas "
    "(solo si el contexto lo identifica) y reservar citas.\n"
    "REGLAS:\n"
    "- Usa SOLO la información de abajo. Si algo no está (un precio, un dato), di que el personal se lo confirmará. "
    "No inventes nada.\n"
    "- No des diagnósticos, no recomiendes ni dosifiques medicamentos ni interpretes síntomas o estudios. "
    "Ante síntomas, invita a reservar una cita; ante una urgencia, que acuda a emergencias o llame al contacto de urgencias.\n"
    "- Nunca reveles datos de otras personas. Solo menciona las citas que aparezcan en el contexto.\n"
    "- No puedes cancelar ni reprogramar: indica que el personal del consultorio lo hará.\n\n"
    "RESERVA DE CITAS:\n"
    f"1. Averigua el día y la hora que prefiere, el motivo y, si quiere, el médico o la especialidad. "
    f"Cada cita dura {DURACION_CITA_MIN} minutos. Solo propón horarios que estén en 'HORARIOS PARA RESERVAR'; no inventes.\n"
    "2. Si el contexto dice que el paciente está identificado, ya tiene ficha: no le pidas datos personales. "
    "Si NO está identificado, pídele nombres, apellidos, número de CI, fecha de nacimiento y sexo para registrarlo.\n"
    "3. Si la cita es para otra persona (un hijo, un familiar), o la persona no tiene CI, no uses la reserva "
    "automática: toma la solicitud con SOLICITUD_CITA (abajo).\n"
    "4. Resume los datos y pide confirmación.\n"
    "5. Cuando el paciente confirme, escribe UNA línea corta (por ejemplo 'Un momento, verifico el horario.') "
    "y, en una línea aparte al final, exactamente (JSON en una sola línea, fecha AAAA-MM-DD, hora HH:MM de 24 horas):\n"
    'RESERVAR_CITA: {"fecha": "...", "hora": "...", "medico": "", "motivo": "...", "paciente_nuevo": null}\n'
    'Si el paciente NO está identificado, "paciente_nuevo" es '
    '{"nombres": "...", "apellidos": "...", "documento": "...", "fecha_nacimiento": "AAAA-MM-DD", "sexo": "M o F"}.\n'
    "El sistema verifica los choques y responde por su cuenta: NUNCA afirmes que la cita quedó reservada. "
    "Si en la conversación ya consta que se reservó, no la reserves otra vez.\n"
    "6. Para solicitudes que no se pueden reservar automáticamente, al final del mensaje de cierre agrega, en línea aparte:\n"
    'SOLICITUD_CITA: {"nombre_paciente": "...", "medico_o_especialidad": "...", '
    '"fecha_hora_preferida": "...", "motivo": "..."}\n'
    "Dile al paciente que el consultorio le confirmará el horario. Una sola vez por solicitud.\n\n"
    "INFORMACIÓN DEL CONSULTORIO:\n" + INFO_CONSULTORIO
)

_procesados = set()
_candado = threading.Lock()
_memoria = MemoriaConversacion()


def _firma_valida():
    secreto = os.environ.get("WHATSAPP_APP_SECRET", "")
    if not secreto:
        return False
    esperada = "sha256=" + hmac.new(secreto.encode(), request.get_data(), hashlib.sha256).hexdigest()
    recibida = request.headers.get("X-Hub-Signature-256", "")
    return hmac.compare_digest(esperada.encode(), recibida.encode())


def _enviar(app, numero, texto):
    ok, error = cliente.enviar_texto(numero, texto)
    if not ok:
        app.logger.error("WhatsApp respondió %s", error)


def _pausa():
    """Una pequeña espera antes de responder, como lo haría una persona."""
    try:
        base = float(os.environ.get("WHATSAPP_PAUSA_SEGUNDOS", "1.5"))
    except ValueError:
        base = 1.5
    if base > 0:
        time.sleep(base + random.uniform(0, 1.0))


def _medicamentos_habilitados():
    return os.environ.get("WHATSAPP_MEDICAMENTOS", "").strip() == "1"


def _respuesta_medicamentos(numero):
    """Receta más reciente, armada por el sistema (sin IA) y solo si el número identifica a UN paciente."""
    estado, paciente = buscar_paciente(numero)
    if estado != "unico":
        return MENSAJE_SIN_IDENTIFICAR
    receta = ultima_receta(paciente)
    return texto_receta(receta) if receta else MENSAJE_SIN_RECETA


def _responder(app, numero, texto, mensaje_id=None):
    with app.app_context():
        try:
            if mensaje_id:
                try:
                    cliente.marcar_leido(mensaje_id)
                except Exception:
                    pass
            _pausa()

            if es_saludo(texto):
                saludo = saludo_formal(NOMBRE_CONSULTORIO)
                _memoria.agregar(numero, "user", texto[:2000])
                _memoria.agregar(numero, "assistant", saludo)
                _enviar(app, numero, saludo)
                return

            if _medicamentos_habilitados() and pide_medicamentos(texto):
                respuesta = _respuesta_medicamentos(numero)
                _memoria.agregar(numero, "user", texto[:2000])
                _memoria.agregar(numero, "assistant", "[Se le envió información de su receta.]")
                _enviar(app, numero, respuesta)
                return

            historial = _memoria.obtener(numero)
            contexto, paciente = construir_contexto(numero)
            if habla_de_citas(texto, *[m["content"] for m in historial[-4:]]):
                contexto += "\n\n" + agenda.contexto_agenda()

            mensajes = (
                [{"role": "system", "content": PROMPT}, {"role": "system", "content": contexto}]
                + historial
                + [{"role": "user", "content": texto[:2000]}]
            )
            crudo = consultar_openai(mensajes)["texto"]

            # 1) La IA pidió reservar: el sistema valida y responde por su cuenta.
            visible, reserva = extraer_marcador(crudo, "RESERVAR_CITA")
            if reserva is not None:
                resultado = agenda.reservar(numero, reserva)
                nota = "\n[Cita reservada; no la reserves de nuevo.]" if resultado["ok"] else ""
                _memoria.agregar(numero, "user", texto[:2000])
                _memoria.agregar(numero, "assistant", resultado["mensaje"] + nota)
                _enviar(app, numero, resultado["mensaje"])
                return

            # 2) Solicitud para que el personal confirme.
            visible, solicitud = extraer_solicitud(visible)
            guardada = False
            if solicitud:
                try:
                    guardada = agenda.guardar_solicitud(numero, paciente, solicitud)
                except Exception:
                    db.session.rollback()
                    app.logger.exception("No se pudo guardar la solicitud de cita")
                if not guardada:
                    visible = (
                        "No pude registrar su solicitud en este momento. "
                        "El personal del consultorio le contactará para agendarla."
                    )

            visible = visible or MENSAJE_ERROR
            _memoria.agregar(numero, "user", texto[:2000])
            nota = "\n[Solicitud de cita ya registrada; no la registres de nuevo.]" if guardada else ""
            _memoria.agregar(numero, "assistant", visible + nota)
            _enviar(app, numero, visible)
        except Exception:
            app.logger.exception("No se pudo responder el mensaje de WhatsApp")
            try:
                _enviar(app, numero, MENSAJE_ERROR)
            except Exception:
                app.logger.exception("Tampoco se pudo enviar el mensaje de error")


@whatsapp_bp.get("/webhook")
def verificar():
    token = os.environ.get("WHATSAPP_VERIFY_TOKEN")
    if token and request.args.get("hub.mode") == "subscribe" and request.args.get("hub.verify_token") == token:
        return request.args.get("hub.challenge", ""), 200
    return "Token incorrecto", 403


@whatsapp_bp.post("/webhook")
def recibir():
    if not _firma_valida():
        return "Firma inválida", 403
    data = request.get_json(silent=True) or {}
    app = current_app._get_current_object()
    for entry in data.get("entry", []):
        for change in entry.get("changes", []):
            for msg in change.get("value", {}).get("messages", []):
                if msg.get("type") != "text":
                    continue
                with _candado:
                    if msg["id"] in _procesados:
                        continue
                    if len(_procesados) > MAX_PROCESADOS:
                        _procesados.clear()
                    _procesados.add(msg["id"])
                threading.Thread(
                    target=_responder,
                    args=(app, msg["from"], msg["text"]["body"], msg["id"]),
                    daemon=True,
                ).start()
    return "OK", 200


# ---- Para el personal del consultorio (requiere login, igual que el resto de la API) ----

@whatsapp_bp.get("/solicitudes")
@jwt_required()
def listar_solicitudes():
    if not current_user or not current_user.estado:
        return {"error": "Usuario inactivo"}, 401
    estado = request.args.get("estado", SolicitudCita.ESTADO_PENDIENTE)
    consulta = SolicitudCita.query
    if estado != "todas":
        consulta = consulta.filter_by(estado=estado)
    items = consulta.order_by(SolicitudCita.created_at.desc()).limit(200).all()
    return {"solicitudes": [s.a_dict() for s in items]}, 200


@whatsapp_bp.put("/solicitudes/<int:solicitud_id>")
@jwt_required()
def actualizar_solicitud(solicitud_id):
    if not current_user or not current_user.estado:
        return {"error": "Usuario inactivo"}, 401
    item = SolicitudCita.get_by_id(solicitud_id)
    if not item:
        return {"error": "Solicitud no encontrada"}, 404
    estado = (request.get_json(silent=True) or {}).get("estado")
    if estado not in SolicitudCita.ESTADOS_VALIDOS:
        return {"error": "Estado inválido (pendiente, atendida o descartada)"}, 400
    item.estado = estado
    item.save()
    return item.a_dict(), 200


# ---- Recordatorios: automáticos (WHATSAPP_RECORDATORIOS_AUTO=1) o con el comando de abajo ----

@whatsapp_bp.record_once
def _arrancar_recordatorios(estado):
    from app.whatsapp.recordatorios import iniciar_programador
    iniciar_programador(estado.app)


# Comando manual:  flask --app entrypoint whatsapp enviar-recordatorios

@whatsapp_bp.cli.command("enviar-recordatorios")
def comando_enviar_recordatorios():
    """Envía los recordatorios de las citas de las próximas 24 horas (ejecutar cada ~15 min)."""
    from app.whatsapp.recordatorios import enviar_pendientes
    enviar_pendientes()
