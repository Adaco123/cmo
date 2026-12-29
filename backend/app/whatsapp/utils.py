"""Funciones puras (sin base de datos) del bot de WhatsApp."""
import json
import re
import threading
import time
import unicodedata
from datetime import datetime

# Bolivia: celular de 8 dígitos (7XXXXXXX / 6XXXXXXX), con o sin 591.
DIGITOS_COMPARACION = 8

MAX_MENSAJES_MEMORIA = 12
VIDA_MEMORIA_SEGUNDOS = 6 * 3600

_RE_SOLICITUD = re.compile(r"SOLICITUD_CITA:\s*(\{.*?\})\s*$", re.DOTALL | re.MULTILINE)

CAMPOS_SOLICITUD = {
    "nombre_paciente": 150,
    "medico_o_especialidad": 150,
    "fecha_hora_preferida": 150,
    "motivo": 300,
}


def solo_digitos(telefono) -> str:
    return re.sub(r"\D", "", str(telefono or ""))


def sufijo_telefono(telefono) -> str:
    """Últimos 8 dígitos; '' si el número es demasiado corto para comparar."""
    digitos = solo_digitos(telefono)
    return digitos[-DIGITOS_COMPARACION:] if len(digitos) >= DIGITOS_COMPARACION else ""


def extraer_marcador(texto: str, nombre: str):
    """Separa la línea `NOMBRE: {json}` del final del texto. Devuelve (texto_limpio, dict o None)."""
    patron = re.compile(rf"{re.escape(nombre)}:\s*(\{{.*?\}})\s*$", re.DOTALL | re.MULTILINE)
    coincidencias = list(patron.finditer(texto))
    if not coincidencias:
        return re.sub(rf"{re.escape(nombre)}:.*", "", texto, flags=re.DOTALL).strip(), None
    ultima = coincidencias[-1]
    limpio = texto[: ultima.start()].strip()
    try:
        crudo = json.loads(ultima.group(1))
    except ValueError:
        return limpio, None
    return limpio, crudo if isinstance(crudo, dict) else None


def extraer_solicitud(texto: str):
    """Separa la respuesta visible de la línea SOLICITUD_CITA: {...}.

    Devuelve (texto_limpio, solicitud_dict_o_None). El marcador nunca llega al paciente.
    """
    coincidencias = list(_RE_SOLICITUD.finditer(texto))
    if not coincidencias:
        # Si el modelo escribió el marcador pero roto, igual se oculta.
        limpio = re.sub(r"SOLICITUD_CITA:.*", "", texto, flags=re.DOTALL).strip()
        return limpio, None

    ultima = coincidencias[-1]
    limpio = texto[: ultima.start()].strip()
    try:
        crudo = json.loads(ultima.group(1))
    except ValueError:
        return limpio, None
    if not isinstance(crudo, dict):
        return limpio, None

    solicitud = {}
    for campo, maximo in CAMPOS_SOLICITUD.items():
        valor = crudo.get(campo)
        solicitud[campo] = str(valor).strip()[:maximo] if isinstance(valor, (str, int, float)) else ""
    if not solicitud["fecha_hora_preferida"] and not solicitud["motivo"]:
        return limpio, None
    return limpio, solicitud


class MemoriaConversacion:
    """Últimos mensajes por número, en memoria (se pierde al reiniciar Flask)."""

    def __init__(self, maximo=MAX_MENSAJES_MEMORIA, vida=VIDA_MEMORIA_SEGUNDOS):
        self._datos = {}
        self._candado = threading.Lock()
        self._maximo = maximo
        self._vida = vida

    def _purgar(self, ahora):
        vencidos = [k for k, v in self._datos.items() if ahora - v["t"] > self._vida]
        for k in vencidos:
            del self._datos[k]

    def obtener(self, numero) -> list:
        ahora = time.time()
        with self._candado:
            self._purgar(ahora)
            return list(self._datos.get(numero, {}).get("msgs", []))

    def agregar(self, numero, role, contenido):
        ahora = time.time()
        with self._candado:
            self._purgar(ahora)
            entrada = self._datos.setdefault(numero, {"t": ahora, "msgs": []})
            entrada["t"] = ahora
            entrada["msgs"].append({"role": role, "content": contenido})
            entrada["msgs"] = entrada["msgs"][-self._maximo:]


_RE_MEDICAMENTOS = re.compile(
    r"\b(receta|recetas|recetaron|receto|medicamento|medicamentos|medicina|medicinas|"
    r"remedio|remedios|pastilla|pastillas)\b"
)


def pide_medicamentos(texto: str) -> bool:
    plano = unicodedata.normalize("NFKD", str(texto or "").lower())
    plano = "".join(c for c in plano if not unicodedata.combining(c))
    return bool(_RE_MEDICAMENTOS.search(plano))


_PALABRAS_SALUDO = {
    "hola", "holaa", "holi", "buenas", "buenos", "buen", "dia", "dias", "tardes", "noches",
    "tarde", "noche", "saludos", "hello", "hi", "que", "tal", "como", "estan", "esta", "estas",
    "ola", "hey", "buena", "a", "todos", "doctor", "doctora", "dr", "dra",
}
_BASE_SALUDO = {"hola", "holaa", "holi", "buenas", "buenos", "buen", "buena", "saludos", "hello", "hi", "ola", "hey"}


def _sin_tildes(texto) -> str:
    plano = unicodedata.normalize("NFKD", str(texto or "").lower())
    return "".join(c for c in plano if not unicodedata.combining(c))


def es_saludo(texto: str) -> bool:
    """True si el mensaje es solo un saludo ("Hola", "Buenas tardes", "Hola, buen día")."""
    palabras = re.findall(r"[a-z]+", _sin_tildes(texto))
    if not palabras or len(palabras) > 5:
        return False
    return all(p in _PALABRAS_SALUDO for p in palabras) and any(p in _BASE_SALUDO for p in palabras)


def saludo_formal(nombre_consultorio: str, ahora=None) -> str:
    hora = (ahora or datetime.now()).hour
    momento = "Buenos días" if hora < 12 else ("Buenas tardes" if hora < 19 else "Buenas noches")
    return f"{momento}, le saluda el asistente virtual de {nombre_consultorio}. ¿En qué puedo ayudarle?"


_RE_AGENDA = re.compile(
    r"\b(cita|citas|agend\w*|reserv\w*|turno|hora|horas|horario|horarios|disponib\w*|fecha|"
    r"lunes|martes|miercoles|jueves|viernes|sabado|domingo|manana|hoy|semana|atienden|atiende)\b"
)


def habla_de_citas(*textos) -> bool:
    return any(_RE_AGENDA.search(_sin_tildes(t)) for t in textos if t)
