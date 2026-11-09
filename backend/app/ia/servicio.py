from flask import current_app

from app.auditoria.models import Auditoria
from app.db import db
from app.historial_clinico.models import SeguimientoControl
from app.ia.cliente_openai import consultar_openai
from app.ia.contexto_borrador import construir_contexto_borrador
from app.ia.contexto_historial import construir_contexto_historial
from app.ia.contexto_registro import construir_anonimizador, construir_contexto_registro
from app.ia.prompts import SYSTEM_PROMPT, SYSTEM_PROMPT_PACIENTE


def _auditar(usuario, tabla, registro_id, resultado, modo):
    try:
        Auditoria(
            usuario_id=usuario.id,
            accion="CONSULTA_IA",
            tabla_afectada=tabla,
            registro_id=registro_id,
            detalle={"modelo": resultado["modelo"], "tokens": resultado["tokens"], "modo": modo},
        ).save()
    except Exception:
        db.session.rollback()
        current_app.logger.exception("No se pudo registrar la auditoría de la consulta a la IA")


def responder_sobre_registro(registro, mensajes, usuario):
    seguimientos = (
        SeguimientoControl.query
        .filter_by(registro_clinico_id=registro.id)
        .order_by(SeguimientoControl.fecha.asc())
        .all()
    )
    examenes = [e for e in registro.examenes_complementarios if e.estado]
    recetas = [r for r in registro.recetas if r.estado]

    anonimizar = construir_anonimizador(registro.paciente)
    conversacion = [{"role": m["role"], "content": anonimizar(m["content"])} for m in mensajes]
    contexto = construir_contexto_registro(registro, examenes, recetas, seguimientos)

    resultado = consultar_openai(
        [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "system", "content": contexto},
        ]
        + conversacion
    )

    _auditar(usuario, "registros_clinicos", registro.id, resultado, "registro")

    return {"respuesta": resultado["texto"], "modelo": resultado["modelo"]}


def responder_sobre_paciente(paciente, mensajes, usuario, borrador=None):
    anonimizar = construir_anonimizador(paciente)
    conversacion = [{"role": m["role"], "content": anonimizar(m["content"])} for m in mensajes]

    contextos = [{"role": "system", "content": construir_contexto_historial(paciente, anonimizar)}]
    if borrador is not None:
        contextos.append({"role": "system", "content": construir_contexto_borrador(borrador, anonimizar)})

    resultado = consultar_openai(
        [{"role": "system", "content": SYSTEM_PROMPT_PACIENTE}] + contextos + conversacion
    )

    _auditar(usuario, "pacientes", paciente.id, resultado, "borrador" if borrador is not None else "historial")

    return {"respuesta": resultado["texto"], "modelo": resultado["modelo"]}