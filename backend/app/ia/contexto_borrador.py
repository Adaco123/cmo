from app.ia.contexto_registro import _bloque, _limpiar, _linea

MAX_CARACTERES_CAMPO = 3000

ETIQUETAS_SECCIONES = (
    ("motivo", "Motivo de consulta"),
    ("enfermedad_actual", "Enfermedad actual"),
    ("examen_fisico", "Examen físico"),
    ("hallazgos_ecograficos", "Hallazgos ecográficos"),
    ("diagnostico", "Diagnóstico"),
    ("tratamiento", "Tratamiento y medicación indicados en este registro (recetas, exámenes, fórmulas)"),
    ("observaciones", "Observaciones"),
)

ETIQUETAS_VITALES = (
    ("fc", "Frecuencia cardíaca (lpm)"),
    ("fr", "Frecuencia respiratoria (rpm)"),
    ("sat", "Saturación de oxígeno (%)"),
    ("temp", "Temperatura (°C)"),
    ("peso", "Peso (kg)"),
    ("talla", "Talla (m)"),
    ("glu", "Glicemia (mg/dL)"),
)


def _texto(valor, maximo=MAX_CARACTERES_CAMPO) -> str:
    if isinstance(valor, bool) or not isinstance(valor, (str, int, float)):
        return ""
    return str(valor).strip()[:maximo]


def limpiar_borrador(crudo):
    if crudo is None:
        return None
    if not isinstance(crudo, dict):
        raise ValueError("Formato del registro en curso inválido.")

    vitales_crudos = crudo.get("vitales") if isinstance(crudo.get("vitales"), dict) else {}
    secciones_crudas = crudo.get("secciones") if isinstance(crudo.get("secciones"), dict) else {}

    vitales = {clave: _texto(vitales_crudos.get(clave), 20) for clave in ("pa_sys", "pa_dia")}
    vitales.update({clave: _texto(vitales_crudos.get(clave), 20) for clave, _ in ETIQUETAS_VITALES})
    secciones = {clave: _texto(secciones_crudas.get(clave)) for clave, _ in ETIQUETAS_SECCIONES}

    return {
        "vitales": {k: v for k, v in vitales.items() if v},
        "secciones": {k: v for k, v in secciones.items() if v},
        "alergias": _texto(crudo.get("alergias"), 500),
        "control_nota": _texto(crudo.get("control_nota"), 1000),
    }


def _imc(vitales):
    try:
        peso = float(vitales.get("peso", "").replace(",", "."))
        talla = float(vitales.get("talla", "").replace(",", "."))
    except ValueError:
        return None
    return round(peso / (talla ** 2), 1) if talla > 0 else None


def construir_contexto_borrador(borrador, anon) -> str:
    vitales = borrador["vitales"]
    sistolica, diastolica = vitales.get("pa_sys"), vitales.get("pa_dia")
    presion = f"{sistolica}/{diastolica}" if sistolica and diastolica else (sistolica or diastolica)

    lineas_vitales = [_linea("Presión arterial", presion, anon)]
    lineas_vitales += [_linea(etiqueta, vitales.get(clave), anon) for clave, etiqueta in ETIQUETAS_VITALES]
    lineas_vitales.append(_linea("IMC", _imc(vitales), anon))

    lineas_clinicas = [
        _linea(etiqueta, borrador["secciones"].get(clave), anon) for clave, etiqueta in ETIQUETAS_SECCIONES
    ]
    lineas_clinicas.append(_linea("Alergias nuevas detectadas en esta consulta", borrador["alergias"], anon))
    lineas_clinicas.append(_linea("Nota para el próximo control", borrador["control_nota"], anon))

    partes = [_bloque("SIGNOS VITALES", lineas_vitales), _bloque("DATOS CLÍNICOS", lineas_clinicas)]
    cuerpo = "\n\n".join(p for p in partes if p)
    cabecera = (
        "REGISTRO EN CURSO (borrador que el médico está llenando ahora, todavía sin guardar; "
        "los campos que no aparecen están vacíos):"
    )
    return f"{cabecera}\n\n{cuerpo}" if cuerpo else f"{cabecera}\n\nTodavía no se llenó ningún campo."