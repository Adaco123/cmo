"""Consultas a la base de datos para el bot: SOLO citas futuras del propio paciente."""
from datetime import date, datetime

from app.citas.models import Cita
from app.estados_cita.models import EstadoCita
from app.pacientes.models import Paciente
from app.whatsapp.utils import sufijo_telefono

DIAS = ("lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo")
MAX_CITAS = 5


def buscar_paciente(numero):
    """Devuelve (estado, paciente). estado: 'unico' | 'ambiguo' | 'desconocido'.

    Si el teléfono lo comparten varios pacientes (p. ej. una familia) no se
    adivina: el bot no mostrará datos personales de nadie.
    """
    sufijo = sufijo_telefono(numero)
    if not sufijo:
        return "desconocido", None
    candidatos = [
        p for p in Paciente.query.filter(Paciente.estado.is_(True), Paciente.telefono.isnot(None)).all()
        if sufijo_telefono(p.telefono) == sufijo
    ]
    if len(candidatos) == 1:
        return "unico", candidatos[0]
    if len(candidatos) > 1:
        return "ambiguo", None
    return "desconocido", None


def _nombre_medico(medico):
    emp = medico.empleado if medico else None
    return f"Dr(a). {emp.nombres} {emp.apellidos}".strip() if emp else "médico por confirmar"


def citas_futuras(paciente):
    canceladas = [e.id for e in EstadoCita.query.filter_by(nombre="Cancelada").all()]
    ahora = datetime.now()
    consulta = Cita.query.filter(Cita.paciente_id == paciente.id, Cita.fecha >= ahora.date())
    if canceladas:
        consulta = consulta.filter(~Cita.estado_id.in_(canceladas))
    citas = consulta.order_by(Cita.fecha.asc(), Cita.hora_inicio.asc()).all()
    return [c for c in citas if datetime.combine(c.fecha, c.hora_inicio) >= ahora][:MAX_CITAS]


def construir_contexto(numero):
    """Texto de contexto para la IA y el paciente (o None si no está identificado)."""
    hoy = date.today()
    cabecera = f"FECHA DE HOY: {DIAS[hoy.weekday()]} {hoy.isoformat()}."
    estado, paciente = buscar_paciente(numero)

    if estado == "unico":
        citas = citas_futuras(paciente)
        if citas:
            lineas = [
                f"- {DIAS[c.fecha.weekday()]} {c.fecha.isoformat()} a las {c.hora_inicio.strftime('%H:%M')}"
                f" con {_nombre_medico(c.medico)} ({c.estado.nombre if c.estado else 'sin estado'})"
                for c in citas
            ]
            cuerpo = "CITAS PRÓXIMAS DE ESTE PACIENTE (único dato personal que puedes mencionar):\n" + "\n".join(lineas)
        else:
            cuerpo = "Este paciente está registrado pero no tiene citas próximas."
        return f"{cabecera}\nPACIENTE IDENTIFICADO por su número de WhatsApp.\n{cuerpo}", paciente

    if estado == "ambiguo":
        return (
            f"{cabecera}\nEste número está asociado a varios pacientes. No muestres citas ni datos de nadie; "
            "para consultas de citas pide que el personal del consultorio lo confirme.",
            None,
        )
    return (
        f"{cabecera}\nEste número NO está identificado como paciente registrado. No muestres citas ni datos "
        "personales; para consultas de citas existentes indica que el personal del consultorio lo confirmará.",
        None,
    )


def ultima_receta(paciente):
    """Receta activa más reciente del paciente (de sus consultas activas), o None."""
    recetas = {}
    for consulta in paciente.consultas or []:
        if not consulta.estado:
            continue
        propias = list(consulta.recetas or [])
        if consulta.registro_clinico:
            propias += list(consulta.registro_clinico.recetas or [])
        for r in propias:
            if r.estado:
                recetas[r.id] = r
    if not recetas:
        return None
    return max(recetas.values(), key=lambda r: (r.fecha or date.min, r.id))


def _linea_medicamento(m):
    detalle = " · ".join(
        x.strip() for x in (m.dosis, m.via_administracion, m.frecuencia, m.duracion) if x and x.strip()
    )
    return f"• {m.medicamento}: {detalle}" if detalle else f"• {m.medicamento}"


def texto_receta(receta):
    """Mensaje armado por el sistema (NO pasa por la IA) con lo que escribió el médico."""
    lineas = [f"Tu última receta es del {receta.fecha.strftime('%d/%m/%Y')} ({_nombre_medico(receta.medico)}):"]
    lineas += [_linea_medicamento(m) for m in receta.medicamentos]
    for f in receta.formulas_magistrales:
        lineas.append(f"• Fórmula magistral {f.nombre_formula}: {f.ingredientes}")
    if not receta.medicamentos and not receta.formulas_magistrales:
        lineas.append("Esa receta no tiene medicamentos registrados.")
    if receta.indicaciones_generales and receta.indicaciones_generales.strip():
        lineas.append(f"Indicaciones: {receta.indicaciones_generales.strip()}")
    lineas.append("Sigue siempre las indicaciones de tu médico y consúltale cualquier duda.")
    return "\n".join(lineas)
