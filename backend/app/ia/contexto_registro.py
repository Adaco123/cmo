import re
from datetime import date


def _limpiar(valor) -> str:
    if valor is None:
        return ""
    return str(valor).strip()


def _edad(fecha_nacimiento, referencia) -> str:
    if not fecha_nacimiento:
        return "no registrada"
    ref = referencia or date.today()
    anios = ref.year - fecha_nacimiento.year - (
        (ref.month, ref.day) < (fecha_nacimiento.month, fecha_nacimiento.day)
    )
    if anios >= 2:
        return f"{anios} años"
    meses = (ref.year - fecha_nacimiento.year) * 12 + ref.month - fecha_nacimiento.month
    if ref.day < fecha_nacimiento.day:
        meses -= 1
    return f"{max(meses, 0)} meses"


def _sexo(codigo) -> str:
    return {"M": "masculino", "F": "femenino"}.get(_limpiar(codigo).upper(), "no especificado")


def construir_anonimizador(paciente):
    palabras = set()
    if paciente:
        for campo in (paciente.nombres, paciente.apellidos):
            for palabra in _limpiar(campo).split():
                if len(palabra) >= 3:
                    palabras.add(palabra)
    if not palabras:
        return lambda texto: texto
    patron = re.compile(
        r"\b(" + "|".join(re.escape(p) for p in sorted(palabras, key=len, reverse=True)) + r")\b",
        re.IGNORECASE,
    )
    return lambda texto: patron.sub("[PACIENTE]", texto)


def _linea(etiqueta: str, valor, anon):
    texto = _limpiar(valor)
    return f"- {etiqueta}: {anon(texto)}" if texto else None


def _bloque(titulo: str, lineas: list) -> str:
    cuerpo = [linea for linea in lineas if linea]
    return f"{titulo}\n" + "\n".join(cuerpo) if cuerpo else ""


def construir_contexto_registro(registro, examenes, recetas, seguimientos) -> str:
    paciente = registro.paciente
    anon = construir_anonimizador(paciente)
    partes = []

    partes.append(_bloque("DATOS DEL PACIENTE", [
        f"- Edad: {_edad(paciente.fecha_nacimiento if paciente else None, registro.fecha)}",
        f"- Sexo: {_sexo(paciente.sexo if paciente else None)}",
        _linea("Alergias registradas", registro.alergias, anon),
    ]))

    partes.append(_bloque("CONSULTA", [
        _linea("Fecha", registro.fecha, anon),
        _linea("Motivo de consulta", registro.motivo_consulta, anon),
        _linea("Diagnóstico registrado por el médico", registro.diagnostico, anon),
        _linea("Enfermedad actual", registro.enfermedad_actual, anon),
        _linea("Examen físico", registro.examen_fisico, anon),
        _linea("Hallazgos ecográficos", registro.hallazgos_ecograficos, anon),
        _linea("Observaciones", registro.observaciones, anon),
    ]))

    peso, talla = registro.peso, registro.talla
    imc = None
    try:
        if peso and talla and float(talla) > 0:
            imc = round(float(peso) / (float(talla) ** 2), 1)
    except (TypeError, ValueError):
        imc = None
    partes.append(_bloque("SIGNOS VITALES", [
        _linea("Presión arterial", registro.presion_arterial, anon),
        _linea("Frecuencia cardíaca (lpm)", registro.frecuencia_cardiaca, anon),
        _linea("Frecuencia respiratoria (rpm)", registro.frecuencia_respiratoria, anon),
        _linea("Saturación de oxígeno (%)", registro.saturacion_oxigeno, anon),
        _linea("Temperatura (°C)", registro.temperatura, anon),
        _linea("Glicemia (mg/dL)", registro.glicemia, anon),
        _linea("Peso (kg)", peso, anon),
        _linea("Talla (m)", talla, anon),
        _linea("IMC", imc, anon),
    ]))

    partes.append(_bloque("TRATAMIENTO YA INDICADO POR EL MÉDICO (texto libre)", [
        _linea("Tratamiento", registro.tratamiento, anon),
        _linea("Nota de control", registro.consulta_control, anon),
    ]))

    lineas_recetas = []
    for receta in recetas:
        origen = "seguimiento" if receta.seguimiento_control_id else "consulta inicial"
        cabecera = f"- Receta de {origen} ({_limpiar(receta.fecha)})"
        if receta.indicaciones_generales:
            cabecera += f": {anon(_limpiar(receta.indicaciones_generales))}"
        lineas_recetas.append(cabecera)
        for med in receta.medicamentos:
            detalle = " · ".join(
                x for x in (med.dosis, med.via_administracion, med.frecuencia, med.duracion) if _limpiar(x)
            )
            lineas_recetas.append(f"    • {_limpiar(med.medicamento)}: {anon(detalle)}")
        for formula in receta.formulas_magistrales:
            lineas_recetas.append(
                f"    • Fórmula magistral {_limpiar(formula.nombre_formula)}: {anon(_limpiar(formula.ingredientes))}"
            )
        for examen in receta.examenes:
            lineas_recetas.append(f"    • Examen solicitado: {_limpiar(examen.nombre_examen)}")
    partes.append(_bloque("RECETAS", lineas_recetas))

    lineas_examenes = []
    for examen in examenes:
        resultado = anon(_limpiar(examen.resultado)) or "sin resultado"
        observaciones = anon(_limpiar(examen.observaciones))
        texto = f"- {_limpiar(examen.nombre_examen)} ({_limpiar(examen.fecha)}): {resultado}"
        if observaciones:
            texto += f" | Observaciones: {observaciones}"
        lineas_examenes.append(texto)
    partes.append(_bloque(
        "EXÁMENES COMPLEMENTARIOS (solo texto; las imágenes/PDF no se envían)", lineas_examenes
    ))

    lineas_seguimientos = [
        f"- {_limpiar(s.fecha)}: {anon(_limpiar(s.evolucion)) or 'sin evolución escrita'}"
        for s in seguimientos
    ]
    partes.append(_bloque("SEGUIMIENTOS DE CONTROL", lineas_seguimientos))

    cuerpo = "\n\n".join(p for p in partes if p)
    return "DATOS DEL REGISTRO CLÍNICO (contexto de la conversación):\n\n" + cuerpo