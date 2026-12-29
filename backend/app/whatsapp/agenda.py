"""Horarios libres y reserva automática de citas (con base de datos).

La IA nunca escribe en la agenda: pide una reserva y este módulo valida horario de
atención, choques con citas y controles, y registro del paciente antes de guardar.
"""
from datetime import date, datetime, timedelta

from marshmallow import ValidationError
from sqlalchemy.exc import IntegrityError

from app.citas.models import Cita
from app.consultas.models import Consulta
from app.db import db
from app.estados_cita.models import EstadoCita
from app.historial_clinico.models import HistoriaClinica, RegistroClinico, SeguimientoControl
from app.medicos.models import Medico
from app.pacientes.models import Paciente
from app.pacientes.schemas import PacienteSchema
from app.shared.disponibilidad_medico import existe_choque_con_cita, existe_choque_con_seguimiento
from app.whatsapp import agenda_calculo as calc
from app.whatsapp.contexto import _nombre_medico, buscar_paciente
from app.whatsapp.info_consultorio import (
    DIAS_MAX_RESERVA, DIAS_VISTA_HORARIOS, DURACION_CITA_MIN, HORARIO_ATENCION,
    MIN_ANTICIPACION_MIN, PASO_HORARIOS_MIN,
)
from app.whatsapp.models import SolicitudCita
from app.whatsapp.utils import _sin_tildes, sufijo_telefono

_schema_paciente = PacienteSchema()


# ---------------------------------------------------------------- datos

def medicos_activos():
    return [m for m in Medico.query.filter_by(estado=True).all() if m.empleado and m.empleado.estado]


def _ocupados(medico_ids, desde: date, hasta: date):
    """{medico_id: [(inicio, fin), ...]} con citas no canceladas y controles de seguimiento."""
    res = {i: [] for i in medico_ids}
    if not medico_ids:
        return res
    canceladas = [e.id for e in EstadoCita.query.filter_by(nombre="Cancelada").all()]
    q = Cita.query.filter(Cita.medico_id.in_(medico_ids), Cita.fecha >= desde, Cita.fecha <= hasta)
    if canceladas:
        q = q.filter(~Cita.estado_id.in_(canceladas))
    for c in q.all():
        ini = datetime.combine(c.fecha, c.hora_inicio)
        fin = datetime.combine(c.fecha, c.hora_fin) if c.hora_fin else ini + timedelta(minutes=DURACION_CITA_MIN)
        res[c.medico_id].append((ini, fin))

    seguimientos = (
        SeguimientoControl.query
        .join(RegistroClinico, RegistroClinico.id == SeguimientoControl.registro_clinico_id)
        .join(Consulta, Consulta.id == RegistroClinico.consulta_id)
        .filter(
            SeguimientoControl.medico_id.in_(medico_ids),
            SeguimientoControl.proxima_fecha_control >= desde,
            SeguimientoControl.proxima_fecha_control <= hasta,
            SeguimientoControl.hora_inicio.isnot(None),
            SeguimientoControl.hora_fin.isnot(None),
            Consulta.estado.is_(True),
        )
        .all()
    )
    for s in seguimientos:
        res[s.medico_id].append((
            datetime.combine(s.proxima_fecha_control, s.hora_inicio),
            datetime.combine(s.proxima_fecha_control, s.hora_fin),
        ))
    return res


def contexto_agenda() -> str:
    """Bloque de texto con los horarios libres de los próximos días (para la IA)."""
    medicos = medicos_activos()
    if not medicos:
        return "AGENDA: no hay médicos activos; no se pueden reservar citas por ahora."
    ahora = datetime.now()
    hoy = ahora.date()
    ocupados = _ocupados([m.id for m in medicos], hoy, hoy + timedelta(days=DIAS_VISTA_HORARIOS))

    lineas = []
    for i in range(DIAS_VISTA_HORARIOS):
        dia = hoy + timedelta(days=i)
        libres = calc.libres_union(HORARIO_ATENCION, dia, DURACION_CITA_MIN, PASO_HORARIOS_MIN,
                                   ocupados, ahora, MIN_ANTICIPACION_MIN)
        if libres:
            rangos = calc.comprimir(libres, PASO_HORARIOS_MIN)
            lineas.append(f"- {calc.etiqueta_dia(datetime.combine(dia, datetime.min.time()))}: "
                          f"{calc.texto_rangos(rangos)}")
    cuerpo = "\n".join(lineas) if lineas else "No hay horarios libres en los próximos días."
    medicos_txt = "\n".join(f"- {_nombre_medico(m)} ({m.especialidad})" for m in medicos)
    return (
        f"HORARIOS PARA RESERVAR. Cada cita dura {DURACION_CITA_MIN} minutos. Los rangos indican a qué hora "
        f"puede EMPEZAR la cita (cada {PASO_HORARIOS_MIN} min); ya están descontados los ocupados:\n"
        f"{cuerpo}\n\nMÉDICOS:\n{medicos_txt}"
    )


# ---------------------------------------------------------------- reserva

def guardar_solicitud(numero, paciente, solicitud, maximo_pendientes=3) -> bool:
    pendientes = SolicitudCita.query.filter_by(telefono=numero, estado=SolicitudCita.ESTADO_PENDIENTE).count()
    if pendientes >= maximo_pendientes:
        return False
    SolicitudCita(telefono=numero, paciente_id=paciente.id if paciente else None, **solicitud).save()
    return True


def _filtrar_medicos(medicos, pista):
    pista = _sin_tildes(pista or "").strip()
    if not pista:
        return medicos
    palabras = [p for p in pista.replace(".", " ").split() if len(p) >= 3 and p not in ("doctor", "doctora")]
    if not palabras:
        return medicos
    res = []
    for m in medicos:
        texto = _sin_tildes(f"{m.empleado.nombres} {m.empleado.apellidos} {m.especialidad}")
        if any(p in texto for p in palabras):
            res.append(m)
    return res


def _cuando(dt) -> str:
    return f"{calc.etiqueta_dia(dt)} a las {dt.strftime('%H:%M')}"


def _resultado(ok, mensaje, derivar=False):
    return {"ok": ok, "mensaje": mensaje, "derivar": derivar}


def _derivar(numero, paciente, datos, motivo_extra=""):
    """La reserva automática no es posible: queda como solicitud para el personal."""
    solicitud = {
        "nombre_paciente": "",
        "medico_o_especialidad": str(datos.get("medico") or "")[:150],
        "fecha_hora_preferida": f"{datos.get('fecha', '')} {datos.get('hora', '')}".strip()[:150],
        "motivo": (str(datos.get("motivo") or "") + (f" {motivo_extra}" if motivo_extra else "")).strip()[:300],
    }
    nuevo = datos.get("paciente_nuevo") if isinstance(datos.get("paciente_nuevo"), dict) else {}
    solicitud["nombre_paciente"] = f"{nuevo.get('nombres', '')} {nuevo.get('apellidos', '')}".strip()[:150]
    try:
        guardada = guardar_solicitud(numero, paciente, solicitud)
    except Exception:
        db.session.rollback()
        guardada = False
    if guardada:
        return _resultado(False, "No pude dejarle la cita reservada de forma automática, pero ya pasé su solicitud "
                                 "al personal y ellos le confirmarán por este medio lo antes posible.", True)
    return _resultado(False, "No pude dejarle la cita reservada de forma automática. Por favor comuníquese con "
                             "el consultorio y con gusto le ayudarán.", True)


def _resolver_paciente(numero, datos):
    """Devuelve (paciente, None) o (None, resultado_de_error)."""
    estado, paciente = buscar_paciente(numero)
    if estado == "unico":
        return paciente, None
    if estado == "ambiguo":
        return None, _derivar(numero, None, datos, "(número asociado a varios pacientes)")

    nuevo = datos.get("paciente_nuevo")
    if not isinstance(nuevo, dict):
        return None, _resultado(False, "Para reservar necesito registrarle primero. ¿Me indica sus nombres y apellidos, "
                                       "su número de CI, su fecha de nacimiento y su sexo?")
    documento = str(nuevo.get("documento") or "").strip()
    if not documento:
        return None, _derivar(numero, None, datos, "(sin CI, requiere registro por el personal)")

    try:
        fecha_nac = datetime.strptime(str(nuevo.get("fecha_nacimiento", "")), "%Y-%m-%d").date()
    except ValueError:
        return None, _resultado(False, "No logré entender su fecha de nacimiento. ¿Me la repite con día, mes y año?")

    existente = Paciente.query.filter_by(documento=documento).first()
    if existente is not None:
        if existente.estado and existente.fecha_nacimiento == fecha_nac:
            return existente, None
        return None, _derivar(numero, None, datos, "(no se pudo validar la identidad)")

    sexo = str(nuevo.get("sexo") or "").strip().upper()[:1]
    sexo = {"H": "M", "V": "M"}.get(sexo, sexo)
    try:
        data = _schema_paciente.load({
            "nombres": str(nuevo.get("nombres") or "").strip(),
            "apellidos": str(nuevo.get("apellidos") or "").strip(),
            "documento": documento,
            "fecha_nacimiento": fecha_nac.isoformat(),
            "sexo": sexo,
            "telefono": sufijo_telefono(numero),
            "origen": "propio",
        })
    except ValidationError:
        return None, _resultado(False, "Alguno de sus datos no me quedó claro. ¿Me confirma sus nombres y apellidos "
                                       "(solo letras), su CI, su fecha de nacimiento y su sexo (M o F)?")
    try:
        paciente = Paciente(**data)
        paciente.save()
        HistoriaClinica(paciente_id=paciente.id, estado=True).save()
    except IntegrityError:
        db.session.rollback()
        return None, _derivar(numero, None, datos, "(no se pudo registrar al paciente)")
    return paciente, None


def reservar(numero, datos):
    """Intenta reservar. Devuelve {"ok", "mensaje", "derivar"}; el mensaje se envía tal cual al paciente."""
    if not isinstance(datos, dict):
        return _resultado(False, "No logré entender el horario. ¿Me indica el día y la hora que prefiere?")

    ahora = datetime.now()
    try:
        inicio = datetime.strptime(f"{datos.get('fecha')} {datos.get('hora')}", "%Y-%m-%d %H:%M")
    except ValueError:
        return _resultado(False, "No logré entender el día u hora. ¿Me los indica de nuevo, por ejemplo "
                                 "«martes a las 16:00»?")

    if inicio < ahora + timedelta(minutes=MIN_ANTICIPACION_MIN):
        return _resultado(False, "Ese horario ya no está disponible porque se necesita al menos una hora de "
                                 "anticipación. ¿Probamos con otro?")
    if inicio > ahora + timedelta(days=DIAS_MAX_RESERVA):
        return _resultado(False, f"Por ahora solo puedo reservar con hasta {DIAS_MAX_RESERVA} días de anticipación. "
                                 "¿Elegimos una fecha más cercana?")
    if not calc.dentro_de_horario(HORARIO_ATENCION, inicio, DURACION_CITA_MIN):
        return _resultado(False, "A esa hora no estamos atendiendo. Con gusto le busco otro horario; "
                                 "¿qué día y hora le queda bien?")

    medicos = medicos_activos()
    candidatos = _filtrar_medicos(medicos, datos.get("medico"))
    if not candidatos:
        nombres = ", ".join(_nombre_medico(m) for m in medicos) or "ninguno por ahora"
        return _resultado(False, f"No encontré a ese médico. Los que atienden son: {nombres}. ¿Con quién prefiere?")

    dia = inicio.date()
    ocupados = _ocupados([m.id for m in candidatos], dia, dia + timedelta(days=8))
    elegido = next((m for m in candidatos if calc.esta_libre(ocupados[m.id], inicio, DURACION_CITA_MIN)), None)

    if elegido is None:
        alt = calc.alternativas(HORARIO_ATENCION, inicio, DURACION_CITA_MIN, PASO_HORARIOS_MIN,
                                ocupados, ahora, MIN_ANTICIPACION_MIN)
        if alt:
            opciones = ", ".join(_cuando(t) for t in alt)
            return _resultado(False, f"Lo siento, ese horario ya está ocupado. Tengo libre: {opciones}. "
                                     "¿Le sirve alguno?")
        return _resultado(False, "Lo siento, ese horario ya está ocupado y no veo otros libres en los próximos días. "
                                 "El personal del consultorio le ayudará a encontrar un espacio.", True)

    paciente, error = _resolver_paciente(numero, datos)
    if error:
        return error

    fin = inicio + timedelta(minutes=DURACION_CITA_MIN)
    # Última verificación con las mismas reglas que usa la pantalla de citas.
    if existe_choque_con_cita(elegido.id, dia, inicio.time(), fin.time()) or \
            existe_choque_con_seguimiento(elegido.id, dia, inicio.time(), fin.time()):
        return _resultado(False, "Lo siento, justo acaban de ocupar ese horario. ¿Le busco otro?")

    estado = EstadoCita.query.filter_by(nombre="Programada").first() or EstadoCita.query.order_by(EstadoCita.id).first()
    if estado is None:
        return _derivar(numero, paciente, datos, "(no hay estados de cita configurados)")
    try:
        Cita(
            paciente_id=paciente.id,
            medico_id=elegido.id,
            consultorio_id=elegido.empleado.consultorio_id or paciente.consultorio_id,
            fecha=dia,
            hora_inicio=inicio.time(),
            hora_fin=fin.time(),
            motivo=str(datos.get("motivo") or "Reservada por WhatsApp")[:200],
            estado_id=estado.id,
        ).save()
    except IntegrityError:
        db.session.rollback()
        return _derivar(numero, paciente, datos, "(error al guardar la cita)")

    nombre = (paciente.nombres or "").split()[0].title() if paciente.nombres else ""
    saludo = f"Listo, {nombre}. " if nombre else "Listo. "
    return _resultado(True, (
        f"{saludo}Su cita quedó reservada para el {_cuando(inicio)} con {_nombre_medico(elegido)}. "
        "Le enviaremos un recordatorio un día antes. Si necesita cambiarla, escríbame por aquí y el personal "
        "se encargará."
    ))
