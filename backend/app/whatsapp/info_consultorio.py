"""Información y reglas del consultorio que usa el bot.

EDITA ESTE ARCHIVO con los datos reales. El bot solo afirma lo que aparezca aquí:
si un dato no está, dirá que el personal lo confirmará.
Todo lo marcado como EJEMPLO es inventado para pruebas: reemplázalo antes de usarlo con pacientes.
"""

NOMBRE_CONSULTORIO = "Consultores Médicos Oruro"

# ---- Reglas de la agenda (el sistema las usa para calcular horarios libres) ----
DURACION_CITA_MIN = 45        # igual que la pantalla "Crear cita" (inicio + 45 min)
PASO_HORARIOS_MIN = 15        # cada cuántos minutos puede empezar una cita
MIN_ANTICIPACION_MIN = 60     # no se reserva con menos de 1 hora de anticipación
DIAS_VISTA_HORARIOS = 7       # días que se le muestran a la IA
DIAS_MAX_RESERVA = 30         # hasta cuántos días adelante se puede reservar

# Horas de atención por día de la semana (0 = lunes ... 6 = domingo). EJEMPLO.
HORARIO_ATENCION = {
    0: [("08:00", "12:00"), ("14:30", "19:00")],
    1: [("08:00", "12:00"), ("14:30", "19:00")],
    2: [("08:00", "12:00"), ("14:30", "19:00")],
    3: [("08:00", "12:00"), ("14:30", "19:00")],
    4: [("08:00", "12:00"), ("14:30", "19:00")],
    5: [("08:00", "12:00")],
}

# ---- Recordatorios ----
HORAS_ANTES_RECORDATORIO = 24
TEXTO_LABORATORIO = "Si tiene exámenes de laboratorio recientes, por favor tráigalos a su consulta."

INFO_CONSULTORIO = """\
- Nombre: Consultores Médicos Oruro
- Dirección: [COMPLETAR dirección y referencias para llegar]
- Horario de atención (EJEMPLO): lunes a viernes de 08:00 a 12:00 y de 14:30 a 19:00; sábados de 08:00 a 12:00. Domingos cerrado.
- Médicos y especialidades: los de la lista MÉDICOS del contexto.
- Teléfono / contacto para urgencias: [COMPLETAR]

PRECIOS (EJEMPLO, inventados para pruebas; en bolivianos, Bs):
- Consulta general: Bs 150
- Consulta de especialidad (pediatría, ginecología y otras): Bs 200
- Control o seguimiento: Bs 100
- Ecografía obstétrica: Bs 220
- Ecografía abdominal: Bs 180
- Electrocardiograma: Bs 120
- Exámenes de laboratorio: el precio depende del examen; el personal lo confirma.
Los precios pueden cambiar; si preguntan por algo que no está en esta lista, diga que el personal se lo confirmará.
"""
