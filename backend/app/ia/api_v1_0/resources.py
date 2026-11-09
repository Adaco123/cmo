from flask import request
from flask_jwt_extended import current_user, jwt_required
from flask_restful import Api, Resource

from app.historial_clinico.models import RegistroClinico
from app.ia.api_v1_0 import ia_bp
from app.ia.cliente_openai import IAError, ia_configurada
from app.ia.contexto_borrador import limpiar_borrador
from app.ia.conversacion import validar_mensajes
from app.ia.servicio import responder_sobre_paciente, responder_sobre_registro
from app.pacientes.models import Paciente

api = Api(ia_bp)


class ChatRegistro_Resource(Resource):
    @jwt_required()
    def post(self, registro_id):
        if not current_user or not current_user.estado:
            return {"error": "Usuario inactivo"}, 401

        registro = RegistroClinico.get_by_id(registro_id)
        if not registro or (registro.consulta and not registro.consulta.estado):
            return {"error": "Registro clínico no encontrado"}, 404

        if not ia_configurada():
            return {"error": "La IA no está configurada en el servidor (falta OPENAI_API_KEY)."}, 503

        datos = request.get_json(silent=True) or {}
        try:
            mensajes = validar_mensajes(datos.get("mensajes"))
        except ValueError as err:
            return {"error": str(err)}, 400

        try:
            return responder_sobre_registro(registro, mensajes, current_user), 200
        except IAError as err:
            return {"error": err.mensaje}, err.status_code


class ChatPaciente_Resource(Resource):
    @jwt_required()
    def post(self, paciente_id):
        if not current_user or not current_user.estado:
            return {"error": "Usuario inactivo"}, 401

        paciente = Paciente.get_by_id(paciente_id)
        if not paciente or not paciente.estado:
            return {"error": "Paciente no encontrado"}, 404

        if not ia_configurada():
            return {"error": "La IA no está configurada en el servidor (falta OPENAI_API_KEY)."}, 503

        datos = request.get_json(silent=True) or {}
        try:
            mensajes = validar_mensajes(datos.get("mensajes"))
            borrador = limpiar_borrador(datos.get("borrador"))
        except ValueError as err:
            return {"error": str(err)}, 400

        try:
            return responder_sobre_paciente(paciente, mensajes, current_user, borrador), 200
        except IAError as err:
            return {"error": err.mensaje}, err.status_code


api.add_resource(ChatRegistro_Resource, "/registros/<int:registro_id>/chat")
api.add_resource(ChatPaciente_Resource, "/pacientes/<int:paciente_id>/chat")