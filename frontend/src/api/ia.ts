import api from '../api';

export interface MensajeIA {
  role: 'user' | 'assistant';
  content: string;
}

export interface RespuestaChatIA {
  respuesta: string;
  modelo: string;
}

export const chatIA = async (registroId: number, mensajes: MensajeIA[]): Promise<RespuestaChatIA> => {
  const { data } = await api.post<RespuestaChatIA>(
    `/api/ia/registros/${registroId}/chat`,
    { mensajes },
    { timeout: 115000 },
  );
  return data;
};

export interface BorradorIA {
  vitales: Record<string, string>;
  secciones: Record<string, string>;
  alergias: string;
  control_nota: string;
}

export const chatIAPaciente = async (
  pacienteId: number,
  mensajes: MensajeIA[],
  borrador?: BorradorIA,
): Promise<RespuestaChatIA> => {
  const { data } = await api.post<RespuestaChatIA>(
    `/api/ia/pacientes/${pacienteId}/chat`,
    borrador ? { mensajes, borrador } : { mensajes },
    { timeout: 115000 },
  );
  return data;
};