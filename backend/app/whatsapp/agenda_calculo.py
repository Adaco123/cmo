"""Cálculo de horarios libres. Funciones puras (sin base de datos)."""
from datetime import datetime, time, timedelta

DIAS = ("lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo")


def _hm(texto) -> time:
    h, m = texto.split(":")
    return time(int(h), int(m))


def ventanas(horario, dia):
    return [
        (datetime.combine(dia, _hm(a)), datetime.combine(dia, _hm(b)))
        for a, b in horario.get(dia.weekday(), [])
    ]


def dentro_de_horario(horario, inicio, duracion) -> bool:
    fin = inicio + timedelta(minutes=duracion)
    return any(v_ini <= inicio and fin <= v_fin for v_ini, v_fin in ventanas(horario, inicio.date()))


def inicios_posibles(horario, dia, duracion, paso):
    d, p = timedelta(minutes=duracion), timedelta(minutes=paso)
    res = []
    for ini, fin in ventanas(horario, dia):
        t = ini
        while t + d <= fin:
            res.append(t)
            t += p
    return res


def esta_libre(ocupados, inicio, duracion) -> bool:
    fin = inicio + timedelta(minutes=duracion)
    return not any(inicio < o_fin and fin > o_ini for o_ini, o_fin in ocupados)


def libres_union(horario, dia, duracion, paso, ocupados_por_medico, ahora, anticipacion_min):
    """Inicios en los que al menos un médico está libre, desde ahora + anticipación."""
    minimo = ahora + timedelta(minutes=anticipacion_min)
    res = []
    for inicio in inicios_posibles(horario, dia, duracion, paso):
        if inicio < minimo:
            continue
        if any(esta_libre(oc, inicio, duracion) for oc in ocupados_por_medico.values()):
            res.append(inicio)
    return res


def comprimir(inicios, paso):
    """Junta inicios consecutivos en rangos: [(primero, ultimo), ...]."""
    rangos = []
    for t in sorted(inicios):
        if rangos and t - rangos[-1][1] == timedelta(minutes=paso):
            rangos[-1][1] = t
        else:
            rangos.append([t, t])
    return [(a, b) for a, b in rangos]


def texto_rangos(rangos) -> str:
    partes = []
    for a, b in rangos:
        partes.append(a.strftime("%H:%M") if a == b else f"{a.strftime('%H:%M')} a {b.strftime('%H:%M')}")
    return ", ".join(partes)


def etiqueta_dia(dt) -> str:
    return f"{DIAS[dt.weekday()]} {dt.strftime('%d/%m')}"


def alternativas(horario, pedido, duracion, paso, ocupados_por_medico, ahora, anticipacion_min,
                 cantidad=3, dias=7):
    """Hasta `cantidad` horarios libres: primero los más cercanos del mismo día, luego los siguientes días."""
    dia = pedido.date()
    mismo_dia = libres_union(horario, dia, duracion, paso, ocupados_por_medico, ahora, anticipacion_min)
    mismo_dia = [t for t in mismo_dia if t != pedido]
    elegidos = sorted(sorted(mismo_dia, key=lambda t: abs(t - pedido))[:cantidad])
    d = dia
    while len(elegidos) < cantidad and (d - dia).days < dias:
        d = d + timedelta(days=1)
        for t in libres_union(horario, d, duracion, paso, ocupados_por_medico, ahora, anticipacion_min):
            if len(elegidos) >= cantidad:
                break
            elegidos.append(t)
            break  # un horario por día para dar variedad
    return elegidos
