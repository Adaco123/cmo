export interface SugerenciaIA {
  etiqueta: string;
  pregunta: string;
}

export const SUGERENCIAS_REGISTRO: SugerenciaIA[] = [
  { etiqueta: 'Sugerir tratamiento', pregunta: 'Sugiere el tratamiento más adecuado para este registro.' },
  { etiqueta: 'Alergias e interacciones', pregunta: 'Revisa alergias, contraindicaciones e interacciones con lo ya recetado.' },
  { etiqueta: '¿Qué estudios faltan?', pregunta: '¿Qué estudios complementarios o controles podrían faltar en este caso?' },
  { etiqueta: 'Señales de alarma', pregunta: '¿Qué señales de alarma debo explicarle al paciente?' },
];

export const SUGERENCIAS_HISTORIAL: SugerenciaIA[] = [
  { etiqueta: 'Resumen del historial', pregunta: 'Hazme un resumen de la evolución de este paciente a lo largo de sus registros.' },
  { etiqueta: 'Evolución del peso', pregunta: '¿Cómo ha variado el peso del paciente entre sus registros?' },
  { etiqueta: 'Tratamientos previos', pregunta: '¿Qué tratamientos y medicamentos se le han indicado antes y con qué resultado?' },
  { etiqueta: 'Diagnósticos recurrentes', pregunta: '¿Hay diagnósticos o síntomas que se repitan en su historial?' },
];

export const SUGERENCIAS_BORRADOR: SugerenciaIA[] = [
  { etiqueta: 'Valorar este registro', pregunta: 'Valora el registro que estoy llenando y sugiere el manejo más adecuado.' },
  { etiqueta: 'Revisar la medicación', pregunta: 'Revisa la medicación indicada: dosis según peso y edad, alergias e interacciones.' },
  { etiqueta: 'Peso del registro anterior', pregunta: '¿Cuánto pesaba el paciente en el registro anterior y cómo cambió respecto al actual?' },
  { etiqueta: '¿Qué me falta llenar?', pregunta: '¿Qué datos me faltan por llenar que cambiarían la valoración?' },
];