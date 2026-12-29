"""Envío de mensajes por la WhatsApp Cloud API."""
import os

import requests


def _base():
    return (
        f"https://graph.facebook.com/{os.environ['WHATSAPP_API_VERSION']}/"
        f"{os.environ['WHATSAPP_PHONE_NUMBER_ID']}/messages"
    )


def _post(payload):
    """Devuelve (ok, detalle_del_error)."""
    try:
        r = requests.post(
            _base(),
            headers={"Authorization": f"Bearer {os.environ['WHATSAPP_TOKEN']}"},
            json={"messaging_product": "whatsapp", **payload},
            timeout=15,
        )
    except requests.RequestException as err:
        return False, f"sin conexión: {err}"
    if r.ok:
        return True, ""
    return False, f"{r.status_code}: {r.text[:400]}"


def enviar_texto(numero, texto):
    return _post({"to": numero, "type": "text", "text": {"body": texto[:4096]}})


def enviar_plantilla(numero, nombre, idioma, parametros):
    componentes = []
    if parametros:
        componentes.append({"type": "body", "parameters": [{"type": "text", "text": str(p)} for p in parametros]})
    return _post({
        "to": numero,
        "type": "template",
        "template": {"name": nombre, "language": {"code": idioma}, "components": componentes},
    })


def marcar_leido(mensaje_id):
    """Pone los dos checks azules (mejora la sensación de conversación). No es crítico."""
    return _post({"status": "read", "message_id": mensaje_id})
