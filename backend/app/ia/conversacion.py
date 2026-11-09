MAX_MENSAJES = 30
MAX_CARACTERES_MENSAJE = 4000
MAX_CARACTERES_TOTAL = 24000

ROLES_VALIDOS = ("user", "assistant")


def validar_mensajes(crudos) -> list:
    if not isinstance(crudos, list) or not crudos:
        raise ValueError("Falta el mensaje para la IA.")
    if len(crudos) > MAX_MENSAJES:
        raise ValueError("La conversación es demasiado larga. Inicia una conversación nueva.")

    limpios = []
    total = 0
    for item in crudos:
        if (
            not isinstance(item, dict)
            or item.get("role") not in ROLES_VALIDOS
            or not isinstance(item.get("content"), str)
        ):
            raise ValueError("Formato de mensajes inválido.")
        contenido = item["content"].strip()
        if not contenido:
            raise ValueError("Hay un mensaje vacío.")
        if len(contenido) > MAX_CARACTERES_MENSAJE:
            raise ValueError(f"Cada mensaje puede tener hasta {MAX_CARACTERES_MENSAJE} caracteres.")
        total += len(contenido)
        limpios.append({"role": item["role"], "content": contenido})

    if limpios[-1]["role"] != "user":
        raise ValueError("El último mensaje debe ser del médico.")
    if total > MAX_CARACTERES_TOTAL:
        raise ValueError("La conversación es demasiado larga. Inicia una conversación nueva.")
    return limpios