"""Recordatorios de cita 24 horas antes, por WhatsApp.

Se ejecuta cada ~15 minutos con:   flask --app entrypoint whatsapp enviar-recordatorios
Cada cita recibe UN recordatorio (queda registrado en recordatorios_cita_whatsapp).
"""
import os
import threading
import time
from datetime import datetime, timedelta

from sqlalchemy.exc import IntegrityError

from app.citas.models import Cita
from app.db import db
from app.whatsapp import cliente
from app.whatsapp.contexto import _nombre_medico
from app.whatsapp.agenda_calculo import etiqueta_dia
from app.whatsapp.info_consultorio import HORAS_ANTES_RECORDATORIO, NOMBRE_CONSULTORIO, TEXTO_LABORATORIO
from app.whatsapp.models import RecordatorioCita
from app.whatsapp.utils import solo_digitos, sufijo_telefono

HORAS_MINIMAS = 2  # no se avisa de una cita que empieza en menos de 2 horas


def _numero_whatsapp(telefono):
    sufijo = sufijo_telefono(telefono)
    if not sufijo:
        return None
    digitos = solo_digitos(telefono)
    return digitos if digitos.startswith("591") and len(digitos) >= 11 else f"591{sufijo}"


def _enviar(cita, numero):
    inicio = datetime.combine(cita.fecha, cita.hora_inicio)
    nombre = (cita.paciente.nombres or "").split()[0].title()
    fecha, hora = etiqueta_dia(inicio), inicio.strftime("%H:%M")
    medico = _nombre_medico(cita.medico)

    plantilla = os.environ.get("WHATSAPP_PLANTILLA_RECORDATORIO", "").strip()
    if plantilla:
        # Plantilla aprobada por Meta, con cuatro variables: {{1}} nombre, {{2}} fecha, {{3}} hora, {{4}} médico.
        return cliente.enviar_plantilla(
            numero, plantilla, os.environ.get("WHATSAPP_PLANTILLA_IDIOMA", "es").strip(),
            [nombre, fecha, hora, medico],
        )
    # Sin plantilla solo llega si el paciente escribió en las últimas 24 horas (sirve para pruebas).
    texto = (
        f"Hola {nombre}, le recordamos su cita en {NOMBRE_CONSULTORIO} el {fecha} a las {hora} con {medico}. "
        f"{TEXTO_LABORATORIO} Si no puede asistir, avísenos por este medio."
    )
    return cliente.enviar_texto(numero, texto)


def _reclamar(cita, registro) -> bool:
    """True si ESTE proceso se queda con el envío. Evita duplicados si hay varios procesos."""
    try:
        if registro is None:
            db.session.add(RecordatorioCita(
                cita_id=cita.id, intentos=1, estado=RecordatorioCita.ESTADO_ERROR))
            db.session.commit()
            return True
        filas = RecordatorioCita.query.filter_by(id=registro.id, intentos=registro.intentos).update(
            {"intentos": registro.intentos + 1})
        db.session.commit()
        return filas == 1
    except IntegrityError:
        db.session.rollback()
        return False


def enviar_pendientes(log=print):
    ahora = datetime.now()
    limite = ahora + timedelta(hours=HORAS_ANTES_RECORDATORIO)
    minimo = ahora + timedelta(hours=HORAS_MINIMAS)

    citas = Cita.query.filter(Cita.fecha >= ahora.date(), Cita.fecha <= limite.date()).all()
    enviados = fallidos = 0
    for cita in citas:
        if not cita.estado or cita.estado.nombre != "Programada":
            continue
        inicio = datetime.combine(cita.fecha, cita.hora_inicio)
        if not (minimo < inicio <= limite):
            continue
        registro = RecordatorioCita.query.filter_by(cita_id=cita.id).first()
        if registro and (registro.estado == RecordatorioCita.ESTADO_ENVIADO
                         or registro.intentos >= RecordatorioCita.MAX_INTENTOS):
            continue
        if not _reclamar(cita, registro):
            continue
        registro = RecordatorioCita.query.filter_by(cita_id=cita.id).first()

        numero = _numero_whatsapp(cita.paciente.telefono if cita.paciente else None)
        if not numero:
            ok, error = False, "el paciente no tiene un teléfono válido"
            registro.intentos = RecordatorioCita.MAX_INTENTOS  # sin teléfono no tiene sentido reintentar
        else:
            ok, error = _enviar(cita, numero)

        if ok:
            registro.estado = RecordatorioCita.ESTADO_ENVIADO
            registro.enviado_at = datetime.now().astimezone()
            registro.ultimo_error = None
            enviados += 1
        else:
            registro.estado = RecordatorioCita.ESTADO_ERROR
            registro.ultimo_error = error[:500]
            fallidos += 1
            log(f"Cita {cita.id}: no se pudo enviar el recordatorio ({error})")
        db.session.commit()
    log(f"Recordatorios: {enviados} enviados, {fallidos} con error.")
    return enviados, fallidos


_programador_iniciado = False


def iniciar_programador(app):
    """Revisa las citas cada N minutos dentro del propio backend (sin Programador de tareas).

    Se activa con WHATSAPP_RECORDATORIOS_AUTO=1. Cada WHATSAPP_RECORDATORIOS_CADA_MIN
    minutos (15 por defecto) envía los recordatorios que correspondan.
    """
    global _programador_iniciado
    if os.environ.get("WHATSAPP_RECORDATORIOS_AUTO", "").strip() != "1" or _programador_iniciado:
        return
    # Con `flask run --debug` hay dos procesos (recargador + hijo): solo el hijo trabaja.
    if app.debug and os.environ.get("WERKZEUG_RUN_MAIN") != "true":
        return
    try:
        cada = max(1.0, float(os.environ.get("WHATSAPP_RECORDATORIOS_CADA_MIN", "15"))) * 60
    except ValueError:
        cada = 15 * 60
    _programador_iniciado = True

    def bucle():
        time.sleep(30)  # deja que el servidor termine de arrancar
        while True:
            with app.app_context():
                try:
                    enviar_pendientes(log=app.logger.info)
                except Exception:
                    app.logger.exception("Falló la revisión automática de recordatorios")
                finally:
                    db.session.remove()
            time.sleep(cada)

    threading.Thread(target=bucle, daemon=True, name="recordatorios-whatsapp").start()
    app.logger.info("Recordatorios automáticos activados (cada %d min).", int(cada // 60))
