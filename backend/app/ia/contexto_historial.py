from datetime import date

from app.ia.contexto_registro import _bloque, _edad, _limpiar, _linea, _sexo

MAX_REGISTROS_DETALLE = 8
MAX_REGISTROS_TABLA = 20
MAX_TEXTO = 600


def _recortar(valor, anon) -> str:
    texto = anon(_limpiar(valor))
    return texto if len(texto) <= MAX_TEXTO else texto[:MAX_TEXTO].rstrip() + "…"


def _registros_activos(paciente) -> list:
    historia = paciente.historia_clinica
    if not historia:
        return []
    registros = [r for r in historia.registros_clinicos or [] if r.consulta and r.consulta.estado]
    registros.sort(key=lambda r: (r.fecha or date.min, r.id), reverse=True)
    return registros


def _fila_vitales(registro) -> str:
    return (
        f"- {_limpiar(registro.fecha)}: peso {_limpiar(registro.peso) or '—'} kg"
        f" | talla {_limpiar(registro.talla) or '—'} m"
        f" | PA {_limpiar(registro.presion_arterial) or '—'}"
        f" | FC {_limpiar(registro.frecuencia_cardiaca) or '—'}"
        f" | FR {_limpiar(registro.frecuencia_respiratoria) or '—'}"
        f" | Sat {_limpiar(registro.saturacion_oxigeno) or '—'}%"
        f" | Temp {_limpiar(registro.temperatura) or '—'} °C"
        f" | Glicemia {_limpiar(registro.glicemia) or '—'}"
    )


def _bloque_registro(numero: int, registro, anon) -> str:
    etiqueta = " (el más reciente, es \"el registro anterior\")" if numero == 1 else ""
    lineas = [
        _linea("Motivo de consulta", registro.motivo_consulta, anon),
        _linea("Diagnóstico", registro.diagnostico, anon),
        _linea("Enfermedad actual", _recortar(registro.enfermedad_actual, anon), anon),
        _linea("Examen físico", _recortar(registro.examen_fisico, anon), anon),
        _linea("Hallazgos ecográficos", _recortar(registro.hallazgos_ecograficos, anon), anon),
        _linea("Alergias anotadas", registro.alergias, anon),
        _linea("Tratamiento indicado", _recortar(registro.tratamiento, anon), anon),
        _linea("Observaciones", _recortar(registro.observaciones, anon), anon),
    ]
    for examen in registro.examenes_complementarios or []:
        if examen.estado:
            lineas.append(
                f"- Examen {_limpiar(examen.nombre_examen)}: "
                f"{_recortar(examen.resultado, anon) or 'sin resultado'}"
            )
    for seguimiento in registro.seguimientos_control or []:
        evolucion = _recortar(seguimiento.evolucion, anon)
        if evolucion:
            lineas.append(f"- Seguimiento {_limpiar(seguimiento.fecha)}: {evolucion}")
    return _bloque(f"REGISTRO {numero} — {_limpiar(registro.fecha)}{etiqueta}", lineas)


def construir_contexto_historial(paciente, anon) -> str:
    registros = _registros_activos(paciente)
    alergias = paciente.obtener_alergias()
    partes = [
        _bloque("DATOS DEL PACIENTE", [
            f"- Edad: {_edad(paciente.fecha_nacimiento, None)}",
            f"- Sexo: {_sexo(paciente.sexo)}",
            _linea("Alergias registradas en el historial", ", ".join(alergias), anon),
            f"- Registros clínicos guardados: {len(registros)}",
        ])
    ]

    if not registros:
        partes.append("Este paciente todavía no tiene registros clínicos guardados.")
    else:
        partes.append(_bloque(
            "EVOLUCIÓN DE SIGNOS VITALES (del más reciente al más antiguo)",
            [_fila_vitales(r) for r in registros[:MAX_REGISTROS_TABLA]],
        ))
        for numero, registro in enumerate(registros[:MAX_REGISTROS_DETALLE], start=1):
            partes.append(_bloque_registro(numero, registro, anon))
        resto = registros[MAX_REGISTROS_DETALLE:]
        if resto:
            partes.append(_bloque(
                "REGISTROS MÁS ANTIGUOS (solo fecha y diagnóstico)",
                [f"- {_limpiar(r.fecha)}: {anon(_limpiar(r.diagnostico)) or 'sin diagnóstico'}" for r in resto],
            ))

    cuerpo = "\n\n".join(p for p in partes if p)
    return "HISTORIAL CLÍNICO DEL PACIENTE (contexto de la conversación):\n\n" + cuerpo