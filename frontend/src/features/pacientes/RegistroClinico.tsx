import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import gsap from 'gsap';
import { createPortal } from 'react-dom';
import { subirArchivoExamen, descartarSesionCaptura } from '../../api/archivos';
import { getTiposArchivo, type TipoArchivo } from '../../api/tiposarchivo';
import type { Paciente as ApiPaciente } from '../../api/pacientes';
import Calendario from '../citas/Calendario';
import { useCalendario } from '../../components/CalendarioProvider';
import { useAuth } from '../../components/AuthProvider';
import { useReportesHoy } from '../../components/ReportesHoyProvider';
import { nombreCompleto } from '../../auth';
import Receta from './Receta';
import type { RecetaHandle } from './Receta';
import styles from './RegistroClinico.module.css';
import { createRegistroCompleto } from '../../api/historialClinico';
import type { RegistroCompletoPayload, RegistroCompletoResponse } from '../../api/historialClinico';
import AsistenteIAPanel from './AsistenteIAPanel';
import { SUGERENCIAS_BORRADOR } from './asistenteIASugerencias';
import { chatIAPaciente } from '../../api/ia';
import type { BorradorIA } from '../../api/ia';
import Examenes from './Examenes';
import type { ExamenesHandle } from './Examenes';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faUser, faCapsules, faFlaskVial, faXmark, faCalendarDays, faWandMagicSparkles
} from '@fortawesome/free-solid-svg-icons';
import { useErrorToast } from '../../components/ErrorToastProvider';
import { extractErrorMessage } from '../../utils/errors';

/** Extensión -> nombre de categoría en el catálogo tipos_archivo. El id
 *  real se resuelve contra el catálogo cargado del backend (ver
 *  idTipoArchivoPorExt) — nunca hardcodear el número, mismo criterio que
 *  idEstadoPorDefecto en CrearCita.tsx. */
const NOMBRE_TIPO_ARCHIVO_POR_EXT: Record<string, string> = {
  jpg: 'Imagen', jpeg: 'Imagen', png: 'Imagen',
  pdf: 'PDF',
};

function idTipoArchivoPorExt(ext: string, lista: TipoArchivo[]): number {
  const nombreBuscado = NOMBRE_TIPO_ARCHIVO_POR_EXT[ext];
  return lista.find((t) => t.nombre === nombreBuscado)?.id ?? lista[0]?.id ?? 1;
}

/** "YYYY-MM-DD" en fecha LOCAL, a diferencia de toISOString() que usa UTC
 *  y puede adelantar un día en horas de la noche (Bolivia es UTC-4). */
function toLocalDateString(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** "HH:MM" + minutos -> "HH:MM". Usado para calcular hora_fin sola, sin
 * dejar que se ingrese por teclado (ver hora_fin en "Consulta control"). */
function sumarMinutos(hora: string, minutos: number): string {
  const [h, m] = hora.split(':').map(Number);
  const fecha = new Date();
  fecha.setHours(h, m + minutos, 0, 0);
  return fecha.toTimeString().slice(0, 5);
}

// Forma "aplanada" de un examen ya lista para mandar a la API y para
// iterar en el loop de subida de archivos tras crear el registro.
type ExamenFlat = {
  categoria: 'Laboratorio' | 'Imagenología' | 'Otro';
  nombre_examen: string;
  resultado: string | null;
  observaciones: string | null;
  archivos: File[];
};

const CATEGORIA_LABEL = {
  laboratorio: 'Laboratorio',
  imagenologia: 'Imagenología',
  otros: 'Otro',
} as const;

interface RegistroClinicoProps {
  paciente?: ApiPaciente | null;
  pacienteId?: number;
  consultaId?: number;
  medicoNombre?: string;
  pacienteNombre?: string;
  pacienteEdad?: string;
  diagnosticoPrevio?: string;
  onSave?: (resultado: RegistroCompletoResponse) => void | Promise<void>;
  /** Cierra el modal. Pinta el botón "x" flotante y se dispara también
   *  al hacer click en el fondo (backdrop). */
  onClose?: () => void;
}

type VitalKey = 'pa_sys' | 'pa_dia' | 'fc' | 'fr' | 'sat' | 'temp' | 'peso' | 'talla' | 'glu';

const VITAL_ORDER: VitalKey[] = ['pa_sys', 'pa_dia', 'fc', 'fr', 'sat', 'temp', 'peso', 'talla', 'glu'];

// NOTA: 'tratamiento' se mantiene en esta lista solo como definición de
// metadatos (label/icon) para reutilizarlos en el bloque especial de
// solo lectura más abajo. Se filtra explícitamente del .map() genérico
// porque su edición manual está deshabilitada: el contenido llega
// automáticamente desde Receta.tsx (pestaña Medicamentos).
const SECTIONS = [
  { key: 'motivo', label: 'Motivo de consulta', icon: 'fa-question-circle' },
  { key: 'enfermedad_actual', label: 'Enfermedad actual', icon: 'fa-history' },
  { key: 'examen_fisico', label: 'Examen físico', icon: 'fa-stethoscope' },
  { key: 'hallazgos_ecograficos', label: 'Hallazgos ecográficos', icon: 'fa-wave-square' },
  { key: 'diagnostico', label: 'Diagnóstico', icon: 'fa-diagnoses' },
  { key: 'tratamiento', label: 'Tratamiento', icon: 'fa-prescription-bottle-alt' },
  { key: 'observaciones', label: 'Observaciones', icon: 'fa-comment-medical' },
] as const;

type SectionKey = typeof SECTIONS[number]['key'];

const CONTROL_CHIPS: { label: string; val: string }[] = [
  { label: '7 días', val: '7' },
  { label: 'Sin control', val: '' },
];

/**
 * Formulario de "Nueva consulta" / registro clínico. Es autocontenido:
 * renderiza su propio backdrop + wrapper ancho + botón de cerrar, así
 * que el componente que lo usa (VerPaciente.tsx) solo necesita montarlo
 * condicionalmente, sin envolverlo en su propio wrapper de modal:
 *
 *   {showHistoriaClinica && (
 *     <RegistroClinico paciente={...} onClose={...} onSave={...} />
 *   )}
 */
const RegistroClinico: React.FC<RegistroClinicoProps> = ({
  paciente,
  pacienteId,
  consultaId,
  medicoNombre: medicoNombreProp,
  pacienteNombre = '—',
  pacienteEdad = '—',
  diagnosticoPrevio,
  onSave,
  onClose,
}) => {
  const nombrePaciente = paciente ? `${paciente.nombres || ''} ${paciente.apellidos || ''}`.trim() : (pacienteNombre || '—');
  const edadPaciente = paciente?.edad;
  const pacienteCi = paciente?.documento ?? '—';
  const pacienteIdFinal = paciente?.id ?? pacienteId;
  const diagnostico_ant = paciente?.diagnostico ?? diagnosticoPrevio;

  const { user } = useAuth();
  // medico_id es el id de la tabla `medicos` (viene en /me), NO el id del
  // usuario. 0 = el usuario no está vinculado a un médico: se bloquea al guardar.
  const medicoId = user?.medico_id ?? 0;
  const medicoNombre = medicoNombreProp ?? nombreCompleto(user);

  const pageRef = useRef<HTMLDivElement | null>(null);

  const [vitales, setVitales] = useState<Record<VitalKey, string>>({
    pa_sys: '', pa_dia: '', fc: '', fr: '', sat: '', temp: '', peso: '', talla: '', glu: '',
  });
  // Alergias: dos fuentes separadas.
  // - alergiasPrevias: histórico del paciente (viene de consultas
  //   anteriores vía Paciente.obtener_alergias() en el backend), de solo
  //   lectura, nunca se edita desde este formulario.
  // - alergiasRegistro: lo que el médico escribe/selecciona en ESTA
  //   consulta (alergia nueva detectada ahora); arranca vacío a propósito
  //   para no confundir "alergia nueva" con "alergia ya conocida", y es
  //   lo único que se manda en el payload de este registro clínico.
  // Para mostrar en el panel derecho (dock) y en el warning de
  // Receta.tsx se combinan ambas, así el médico siempre ve el cuadro
  // completo de alergias al recetar, incluida la que acaba de anotar.
  const alergiasPrevias = Array.isArray(paciente?.alergias) ? paciente.alergias.join(', ') : '';
  const [alergiasRegistro, setAlergiasRegistro] = useState('');
  const alergiasCombinadas = [alergiasPrevias, alergiasRegistro]
    .map(s => s.trim())
    .filter(Boolean)
    .join(', ');
  const [secciones, setSecciones] = useState<Record<SectionKey, string>>({
    motivo: '', enfermedad_actual: '', examen_fisico: '', hallazgos_ecograficos: '',
    diagnostico: '', tratamiento: '', observaciones: '',
  });

  const [controlNota, setControlNota] = useState('');
  const [controlFecha, setControlFecha] = useState<Date | null>(null);
  const [controlHoraInicio, setControlHoraInicio] = useState('');
  const controlHoraFin = (() => {
    if (!controlHoraInicio) return '';
    const calculada = sumarMinutos(controlHoraInicio, 45);
    // Si cruza medianoche, calculada queda "menor" que controlHoraInicio
    // en comparación de texto ("00:15" < "23:30") — en ese caso no hay
    // hora_fin automática válida, se manda null (el backend ya lo acepta).
    return calculada > controlHoraInicio ? calculada : '';
  })();
  const calendarioControl = useCalendario();
  const { refrescar: refrescarReportesHoy } = useReportesHoy();

  const vitalRefs = useRef<Record<VitalKey, HTMLInputElement | null>>({
    pa_sys: null, pa_dia: null, fc: null, fr: null, sat: null, temp: null, peso: null, talla: null, glu: null,
  });
  const alergiasRef = useRef<HTMLInputElement | null>(null);
  const controlNotaRef = useRef<HTMLTextAreaElement | null>(null);
  const recetaRef = useRef<RecetaHandle>(null);
  const examenesRef = useRef<ExamenesHandle>(null);

  // El formulario ahora empieza por "Motivo de consulta", así que el foco
  // inicial va ahí (antes iba a la presión arterial, que era el primer campo).
  useEffect(() => { document.getElementById('sec_motivo')?.focus(); }, []);

  // Catálogo de tipos de archivo (para resolver el id por nombre al subir)
  const [tiposArchivo, setTiposArchivo] = useState<TipoArchivo[]>([]);
  useEffect(() => {
    getTiposArchivo()
      .then(setTiposArchivo)
      .catch((err:unknown) => console.error('No se pudo cargar el catálogo de tipos de archivo', err));
  }, []);

  const setVitalRef = (key: VitalKey) => (el: HTMLInputElement | null): void => {
    vitalRefs.current[key] = el;
  };

  const setVital = (key: VitalKey, raw: string, maxLen: number, numeric = true) => {
    const clean = numeric ? raw.replace(/[^0-9]/g, '') : raw.replace(/[^0-9.,]/g, '');
    setVitales(prev => ({ ...prev, [key]: clean }));
    if (numeric && clean.length >= maxLen) {
      const idx = VITAL_ORDER.indexOf(key);
      const nextKey = VITAL_ORDER[idx + 1];
      if (nextKey) vitalRefs.current[nextKey]?.focus();
      else alergiasRef.current?.focus();
    }
  };

  // Talla es un caso especial: en vez de obligar al usuario a escribir el
  // punto decimal a mano ("1.80"), se toman solo los dígitos que escribe
  // (máx. 3: 1 entero + 2 decimales) y se inserta el "." automáticamente
  // después del primer dígito. Así el usuario solo teclea "180" y ve
  // "1.80" en pantalla. Al completar los 3 dígitos salta al siguiente
  // campo (glicemia), igual que el resto de los signos vitales.
  const setTalla = (raw: string) => {
    const digits = raw.replace(/[^0-9]/g, '').slice(0, 3);
    const formatted = digits.length > 1 ? `${digits.slice(0, 1)}.${digits.slice(1)}` : digits;
    setVitales(prev => ({ ...prev, talla: formatted }));
    if (digits.length >= 3) {
      vitalRefs.current.glu?.focus();
    }
  };

  // Recibe el texto ya armado desde Receta.tsx (medicamentos, exámenes y
  // fórmulas) y lo vuelca en secciones.tratamiento. Este es el ÚNICO lugar
  // donde secciones.tratamiento cambia — el textarea correspondiente es de
  // solo lectura, así que no hay otra vía de escritura para ese campo.
  const handleTratamientoChange = (texto: string) => {
    setSecciones(prev => ({ ...prev, tratamiento: texto }));
  };

  // pa (presión arterial), fr (frec. respiratoria), talla y glu (glicemia)
  // quedan fuera de esta lista a propósito: siguen siendo campos editables,
  // pero no son obligatorios para poder guardar el registro. Si la presión
  // arterial queda vacía se manda '' (el backend la acepta).
  const vitalesObligatorios: { label: string; completo: boolean }[] = [
    { label: 'Frecuencia cardíaca', completo: !!vitales.fc.trim() },
    { label: 'Saturación O2', completo: !!vitales.sat.trim() },
    { label: 'Temperatura', completo: !!vitales.temp.trim() },
    { label: 'Peso', completo: !!vitales.peso.trim() },
  ];
  const vitalesFaltantes = vitalesObligatorios.filter(v => !v.completo).map(v => v.label);
  const faltan = vitalesFaltantes.length;
  // La fecha de control ya no depende de la nota de evolución: el backend
  // ahora acepta seguimiento_control con evolucion=null, así que se puede
  // agendar solo la fecha sin escribir nada más.
  const listoParaGuardar = faltan === 0;

  const [saving, setSaving] = useState(false);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const [shake, setShake] = useState(false);

  const [drawerExamOpen, setDrawerExamOpen] = useState(false);
  // Solo el conteo vive en RegistroClinico; los datos reales de cada
  // examen (incluidos los File[]) siguen dentro de Examenes y se leen
  // recién al guardar, vía examenesRef.current.getPayload().
  const [examCount, setExamCount] = useState(0);

  const controlFechaLegible = useMemo(() => {
    if (!controlFecha) return null;
    return controlFecha.toLocaleDateString('es-BO', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }, [controlFecha]);

  // "7 días" es el único atajo que queda (el resto se elige visualmente
  // con el calendario); "Sin control" limpia la fecha por completo.
  const fecha7DiasStr = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return toLocalDateString(d);
  }, []);

  const elegirControlSieteDias = () => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    setControlFecha(d);
  };

  const elegirSinControl = () => setControlFecha(null);

  // Aplana el payload agrupado por categoría que devuelve Examenes,
  // conservando los File[] de cada examen para subirlos después de crear
  // el registro (createRegistroCompleto no maneja binarios).
  const getExamenesFlat = (): ExamenFlat[] => {
    const payload = examenesRef.current?.getPayload();
    if (!payload) return [];
    const flat: ExamenFlat[] = [];
    (['laboratorio', 'imagenologia', 'otros'] as const).forEach((cat) => {
      payload[cat]?.items.forEach((item) => {
        flat.push({
          categoria: CATEGORIA_LABEL[cat],
          nombre_examen: item.nombre_examen,
          resultado: item.resultado,
          observaciones: item.observaciones,
          archivos: item.archivos,
        });
      });
    });
    return flat;
  };

  const buildRegistroCompletoPayload = (examenesFlat: ExamenFlat[]): RegistroCompletoPayload => {
    const num = (v: string) => (v.trim() !== '' ? parseFloat(v.replace(',', '.')) : 0);
    // frecuencia_respiratoria, glicemia y talla son opcionales en el
    // backend — a diferencia de num()/parseInt() de arriba, acá NO hay
    // que convertir "vacío" a 0 (0 no es un valor válido: talla=0 ni
    // siquiera pasa el rango del backend, y fr/glicemia=0 se guardaría
    // como un dato falso en vez de "no se tomó").
    const numOpcional = (v: string) => (v.trim() !== '' ? parseFloat(v.replace(',', '.')) : null);
    const intOpcional = (v: string) => {
      const parsed = parseInt(v, 10);
      return Number.isNaN(parsed) ? null : parsed;
    };
    const pa = vitales.pa_sys && vitales.pa_dia ? `${vitales.pa_sys}/${vitales.pa_dia}` : '';

    const proximaFechaControl = controlFecha ? toLocalDateString(controlFecha) : null;

    const ahora = new Date();
    const fecha = toLocalDateString(ahora);
    const hora = ahora.toTimeString().slice(0, 8);

    const payload: RegistroCompletoPayload = {
      consulta: {
        paciente_id: pacienteIdFinal!,
        medico_id: medicoId,
        fecha,
        hora,
        motivo: secciones.motivo.trim() || null,
        diagnostico: secciones.diagnostico.trim() || null,
      },
      registro: {
        presion_arterial: pa,
        frecuencia_cardiaca: parseInt(vitales.fc, 10) || 0,
        frecuencia_respiratoria: intOpcional(vitales.fr),
        saturacion_oxigeno: parseInt(vitales.sat, 10) || 0,
        glicemia: numOpcional(vitales.glu),
        temperatura: num(vitales.temp),
        peso: num(vitales.peso),
        talla: numOpcional(vitales.talla),
        hallazgos_ecograficos: secciones.hallazgos_ecograficos.trim() || '',
        enfermedad_actual: secciones.enfermedad_actual.trim() || null,
        examen_fisico: secciones.examen_fisico.trim() || null,
        tratamiento: secciones.tratamiento.trim() || null,
        alergias: alergiasRegistro.trim() || null,
        observaciones: secciones.observaciones.trim() || null,
        consulta_control: controlNota.trim() || null,
      },
    };

    if (examenesFlat.length) {
      payload.examenes_complementarios = examenesFlat.map(
        ({ categoria, nombre_examen, resultado, observaciones }) => ({
          categoria, nombre_examen, resultado, observaciones,
        })
      );
    }

    const recetaPayload = recetaRef.current?.getPayload();
    if (recetaPayload) {
      payload.recetas = recetaPayload;
    }

    // El seguimiento de control ahora solo depende de la fecha, no de la
    // nota: consulta_control (arriba) es un campo del registro clínico,
    // evolucion es un campo propio del seguimiento que se completa después
    // desde Control.tsx cuando el paciente vuelve.
    if (controlFecha) {
      payload.seguimiento_control = {
        evolucion: null,
        proxima_fecha_control: proximaFechaControl,
        hora_inicio: controlHoraInicio.trim() || null,
        hora_fin: controlHoraFin || null,
      };
    }

    return payload;
  };

  const { showError, showSuccess, confirm } = useErrorToast();

  const handleGuardar = async () => {
    // Evita doble-submit: el botón ya se deshabilita con `saving`, pero
    // el atajo Ctrl+Enter llama a handleGuardar() directo sin pasar por
    // el `disabled` del botón, así que sin este guard dos Ctrl+Enter
    // rápidos podían disparar dos POST y duplicar el registro clínico.
    if (saving) return;
    if (!listoParaGuardar) {
      setShake(true);
      setTimeout(() => setShake(false), 400);
      if (faltan > 0) {
        showError(`Faltan signos vitales obligatorios: ${vitalesFaltantes.join(', ')}.`);
      }
      return;
    }
    if (!medicoId) {
      showError('Tu usuario no está registrado como médico, así que no se puede guardar la consulta. Pide al administrador que lo vincule a un médico.');
      return;
    }
    if (!pacienteIdFinal) {
      showError('No hay un paciente seleccionado.');
      return;
    }

    setSaving(true);
    try {
      const examenesFlat = getExamenesFlat();
      const payload = buildRegistroCompletoPayload(examenesFlat);

      const resultado = await createRegistroCompleto(payload);

      const archivosFallidos: string[] = [];
      for (let i = 0; i < examenesFlat.length; i++) {
        const examenCreado = resultado.examenes_complementarios[i];
        if (!examenCreado) continue;

        for (const archivoObj of examenesFlat[i].archivos) {
          const ext = archivoObj.name.split('.').pop()?.toLowerCase() || '';
          const tipoArchivoId = idTipoArchivoPorExt(ext, tiposArchivo);
          try {
            await subirArchivoExamen(examenCreado.id, archivoObj, tipoArchivoId);
          } catch (errArchivo) {
            console.error(`No se pudo subir el archivo "${archivoObj.name}"`, errArchivo);
            archivosFallidos.push(archivoObj.name);
          }
        }
      }

      examenesRef.current?.reset();
      setExamCount(0);
      recetaRef.current?.reset();
      showSuccess('Registro clínico guardado correctamente');

      // Igual que en CrearCita.tsx y Control.tsx: si se cargó "Consulta
      // control" (fecha/hora de próximo control), createRegistroCompleto
      // ya creó ese seguimiento en el backend, pero CalendarioProvider no
      // se entera solo — sin esto, la agenda del día / "Seguimiento y
      // Control" seguían mostrando la lista vieja hasta recargar la página.
      calendarioControl.refrescarAgenda();
      // El registro crea una Consulta: cuenta en "Pacientes atendidos hoy".
      refrescarReportesHoy();

      // El registro y los exámenes ya se crearon aunque algún archivo no
      // se haya podido subir — se avisa aparte (sin bloquear el flujo de
      // guardado) para que no quede como un fallo silencioso en consola.
      if (archivosFallidos.length) {
        showError(
          archivosFallidos.length === 1
            ? `El registro se guardó, pero no se pudo subir el archivo "${archivosFallidos[0]}". Intenta subirlo de nuevo desde el examen.`
            : `El registro se guardó, pero ${archivosFallidos.length} archivos no se pudieron subir: ${archivosFallidos.join(', ')}. Intenta subirlos de nuevo desde el examen.`
        );
      }

      if (pageRef.current) {
        await new Promise<void>(resolve => {
          gsap.to(pageRef.current, {
            opacity: 0,
            scale: 0.96,
            duration: 0.4,
            ease: 'power2.out',
            onComplete: resolve,
          });
        });
      }

      await onSave?.(resultado);
    } catch (err) {
      const mensaje = extractErrorMessage(
        err,
        'No se pudo guardar el registro clínico. Revisa los datos e intenta de nuevo.',
      );
      showError(mensaje);
    } finally {
      setSaving(false);
    }
  };

  // Siempre apunta a la versión más reciente de handleGuardar (con el estado
  // actual). Así el atajo Ctrl+Enter no depende de una lista manual de
  // dependencias que se pueda desactualizar y guardar con datos viejos.
  const handleGuardarRef = useRef(handleGuardar);
  useEffect(() => {
    handleGuardarRef.current = handleGuardar;
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void handleGuardarRef.current();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const [drawerRxOpen, setDrawerRxOpen] = useState(false);
  const [iaAbierto, setIaAbierto] = useState(false);

  // Foto actual de lo que el médico lleva llenado; se arma en el momento de
  // enviar cada pregunta, así la IA siempre ve la última versión del formulario.
  const construirBorrador = (): BorradorIA => ({
    vitales: { ...vitales },
    secciones: { ...secciones },
    alergias: alergiasRegistro,
    control_nota: controlNota,
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.key.toLowerCase() === 'e') { e.preventDefault(); setDrawerExamOpen(true); }
      if (e.altKey && e.key.toLowerCase() === 'r') { e.preventDefault(); setDrawerRxOpen(true); }
      if (e.altKey && e.key.toLowerCase() === 'i' && pacienteIdFinal) { e.preventDefault(); setIaAbierto(true); }
      if (e.key === 'Escape') { setDrawerExamOpen(false); setDrawerRxOpen(false); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [pacienteIdFinal]);

  // Cerrar/cancelar TODO el registro clínico (no solo un drawer interno)
  // descarta las sesiones de captura QR abiertas ligadas al paciente:
  // esas fotos no deben quedar huérfanas si el médico no llegó a guardar.
  // Antes de cerrar, si hay algo cargado que se perdería (vitales,
  // secciones de texto, alergia nueva, nota/fecha de control, exámenes
  // en el drawer, o una receta armada), se pide confirmación — mismo
  // patrón que el window.confirm ya usado en VerPaciente.tsx.
  const handleCerrarTodo = useCallback(async () => {
    const hayDatosSinGuardar =
      Object.values(vitales).some((v) => v.trim()) ||
      Object.entries(secciones).some(([key, v]) => key !== 'tratamiento' && v.trim()) ||
      !!alergiasRegistro.trim() ||
      !!controlNota.trim() ||
      !!controlFecha ||
      examCount > 0 ||
      recetaRef.current?.getPayload() !== null;

    if (hayDatosSinGuardar) {
      const aceptar = await confirm('Tienes datos sin guardar en este registro clínico. ¿Seguro que quieres cerrar?');
      if (!aceptar) return;
    }

    const sids = examenesRef.current?.getSidsCapturaPendientes() ?? [];
    sids.forEach((sid) => {
      descartarSesionCaptura(sid).catch(() => {
        // Best-effort: si el descarte falla no bloqueamos el cierre del formulario.
      });
    });
    onClose?.();
  }, [onClose, vitales, secciones, alergiasRegistro, controlNota, controlFecha, examCount, confirm]);

  // Sección de texto libre editable (todas menos 'tratamiento', que es de
  // solo lectura y tiene su propio bloque). Se invoca explícitamente en el
  // JSX para controlar el orden en que aparecen en el formulario.
  const renderSeccion = (key: Exclude<SectionKey, 'tratamiento'>) => {
    const s = SECTIONS.find(sec => sec.key === key)!;
    return (
      <div className={`${styles.field} ${styles.fieldPlain}`} key={s.key}>
        <div className={styles.flabel}>
          <i className={`fas ${s.icon} ${styles.ficon}`}></i> {s.label}
          {secciones[s.key].trim() && <span className={styles.badgeOk}>✓</span>}
        </div>
        <textarea
          id={`sec_${s.key}`}
          rows={2}
          value={secciones[s.key]}
          onChange={e => setSecciones(prev => ({ ...prev, [s.key]: e.target.value }))}
        />
      </div>
    );
  };

  return (
    <div className={styles.backdrop} onClick={() => handleCerrarTodo()}>
      <div className={styles.modalWide} onClick={(e) => e.stopPropagation()}>
        {onClose && (
          <button type="button" className={styles.closeBtn} onClick={handleCerrarTodo} aria-label="Cerrar">
            <FontAwesomeIcon icon={faXmark} />
          </button>
        )}

        <div className={styles.page} ref={pageRef}>
          <div className={styles.topbar}>
            <div className={styles.brand}>
              <div className={styles.mark}>
                <FontAwesomeIcon icon={faUser} />
              </div>
              <div>
                <h1>Registro clínico</h1>
                <span>
                  {pacienteIdFinal ? `Paciente #${pacienteIdFinal}` : (consultaId ? `Consulta #${consultaId}` : 'Nuevo Registro')}
                </span>
              </div>
            </div>
          </div>

          <div className={`${styles.card} ${styles.pacienteCard}`}>
            <div className={styles.pinfoGrid}>
              <div className={styles.pinfoItem}>
                <div className={styles.pk}>
                  <i className={`fas fa-user ${styles.ficon}`}></i> Nombre
                </div>
                <div className={styles.pv}>{nombrePaciente}</div>
              </div>
              <div className={styles.pinfoItem}>
                <div className={styles.pk}>
                  <i className={`fas fa-cake-candles ${styles.ficon}`}></i> Edad
                </div>
                <div className={styles.pv}>{edadPaciente}</div>
              </div>
              <div className={`${styles.pinfoItem} ${styles.pinfoAlert} ${alergiasCombinadas.trim() ? styles.tiene : ''}`}>
                <div className={styles.pk}>
                  <i className={`fas fa-triangle-exclamation ${styles.ficon}`}></i> Alergias
                </div>
                <div className={styles.pv}>{alergiasCombinadas.trim() || 'No'}</div>
              </div>
              <div className={styles.pinfoItem}>
                <div className={styles.pk}>
                  <i className={`fas fa-diagnoses ${styles.ficon}`}></i> Diagnóstico principal
                </div>
                <div className={styles.pv}>{diagnostico_ant}</div>
              </div>
            </div>
          </div>

          <div className={styles.grid}>
            <div className={styles.card}>
              {renderSeccion('motivo')}
              {renderSeccion('enfermedad_actual')}

              <div className={styles.field}>
                <div className={styles.flabel}>
                  <i className={`fas fa-heartbeat ${styles.ficon}`}></i> Signos vitales
                  {faltan === 0 && <span className={styles.badgeOk}>✓ completo</span>}
                </div>
                <div className={styles.vitalsRow}>
                  <div className={styles.vslot}>
                    <label>Presión arterial</label>
                    <div className={styles.vinputs}>
                      <input ref={setVitalRef('pa_sys')} className={vitales.pa_sys ? styles.ok : ''} value={vitales.pa_sys}
                        onChange={e => setVital('pa_sys', e.target.value, 3)} inputMode="numeric" maxLength={3} />
                      <span className={styles.sep}>/</span>
                      <input ref={setVitalRef('pa_dia')} className={vitales.pa_dia ? styles.ok : ''} value={vitales.pa_dia}
                        onChange={e => setVital('pa_dia', e.target.value, 3)} inputMode="numeric" maxLength={3} />
                      <span className={styles.unit}>mmHg</span>
                    </div>
                  </div>
                  <div className={styles.vslot}>
                    <label>Frec. cardíaca <span className={styles.reqAsterisk}>*</span></label>
                    <div className={styles.vinputs}>
                      <input ref={setVitalRef('fc')} className={vitales.fc ? styles.ok : ''} value={vitales.fc}
                        onChange={e => setVital('fc', e.target.value, 3)} inputMode="numeric" maxLength={3} />
                      <span className={styles.unit}>lpm</span>
                    </div>
                  </div>
                  <div className={styles.vslot}>
                    <label>Frec. respiratoria</label>
                    <div className={styles.vinputs}>
                      <input ref={setVitalRef('fr')} className={vitales.fr ? styles.ok : ''} value={vitales.fr}
                        onChange={e => setVital('fr', e.target.value, 2)} inputMode="numeric" maxLength={2} />
                      <span className={styles.unit}>rpm</span>
                    </div>
                  </div>
                  <div className={styles.vslot}>
                    <label>Saturación O2 <span className={styles.reqAsterisk}>*</span></label>
                    <div className={styles.vinputs}>
                      <input ref={setVitalRef('sat')} className={vitales.sat ? styles.ok : ''} value={vitales.sat}
                        onChange={e => setVital('sat', e.target.value, 3)} inputMode="numeric" maxLength={3} />
                      <span className={styles.unit}>%</span>
                    </div>
                  </div>
                  <div className={styles.vslot}>
                    <label>Temperatura <span className={styles.reqAsterisk}>*</span></label>
                    <div className={styles.vinputs}>
                      <input ref={setVitalRef('temp')} className={`${styles.wide} ${vitales.temp ? styles.ok : ''}`} value={vitales.temp}
                        onChange={e => setVital('temp', e.target.value, 99, false)} inputMode="decimal" />
                      <span className={styles.unit}>°C</span>
                    </div>
                  </div>
                  <div className={styles.vslot}>
                    <label>Peso <span className={styles.reqAsterisk}>*</span></label>
                    <div className={styles.vinputs}>
                      <input ref={setVitalRef('peso')} className={`${styles.wide} ${vitales.peso ? styles.ok : ''}`} value={vitales.peso}
                        onChange={e => setVital('peso', e.target.value, 99, false)} inputMode="decimal" />
                      <span className={styles.unit}>kg</span>
                    </div>
                  </div>
                  <div className={styles.vslot}>
                    <label>Talla</label>
                    <div className={styles.vinputs}>
                      <input ref={setVitalRef('talla')} className={`${styles.wide} ${vitales.talla ? styles.ok : ''}`} value={vitales.talla}
                        onChange={e => setTalla(e.target.value)} inputMode="numeric" maxLength={4} />
                      <span className={styles.unit}>m</span>
                    </div>
                  </div>
                  <div className={styles.vslot}>
                    <label>Glicemia</label>
                    <div className={styles.vinputs}>
                      <input ref={setVitalRef('glu')} className={`${styles.wide} ${vitales.glu ? styles.ok : ''}`} value={vitales.glu}
                        onChange={e => setVital('glu', e.target.value, 99, false)} inputMode="decimal" />
                      <span className={styles.unit}>mg/dL</span>
                    </div>
                  </div>
                </div>
                <div className={styles.subhint}>Escribe y avanza solo · <kbd>Tab</kbd> también salta al siguiente signo</div>
              </div>

              <div className={`${styles.field} ${styles.fieldAlert}`}>
                <div className={`${styles.flabel} ${styles.flabelAlert}`}>
                  <i className={`fas fa-allergies ${styles.ficon}`}></i> Alergias
                  {alergiasRegistro.trim() && <span className={styles.badgeOk}>✓</span>}
                </div>
                <input ref={alergiasRef} type="text" value={alergiasRegistro} onChange={e => setAlergiasRegistro(e.target.value)} />
                {alergiasPrevias.trim() && (
                  <div className={styles.subhint}>Ya registradas: {alergiasPrevias}</div>
                )}
              </div>

              {renderSeccion('examen_fisico')}
              {renderSeccion('hallazgos_ecograficos')}
              {renderSeccion('diagnostico')}
              {renderSeccion('observaciones')}

              <div className={`${styles.field} ${styles.fieldPlain}`}>
                <div className={styles.flabel}>
                  <i className={`fas fa-calendar-check ${styles.ficon}`}></i> Consulta control
                  {controlNota.trim() && <span className={styles.badgeOk}>✓</span>}
                </div>
                <textarea
                  ref={controlNotaRef}
                  rows={2}
                  value={controlNota}
                  onChange={e => setControlNota(e.target.value)}
                />
                <div className={styles.chips}>
                  {CONTROL_CHIPS.map(c => (
                    <div
                      key={c.label}
                      className={`${styles.chip} ${
                        (c.val === '7' && controlFecha && toLocalDateString(controlFecha) === fecha7DiasStr) ||
                        (c.val === '' && controlFecha === null)
                          ? styles.active : ''
                      }`}
                      onClick={() => (c.val === '7' ? elegirControlSieteDias() : elegirSinControl())}
                    >
                      {c.label}
                    </div>
                  ))}
                  <div className={styles.chip} onClick={calendarioControl.abrir}>
                    <FontAwesomeIcon icon={faCalendarDays} /> {controlFechaLegible ? controlFechaLegible : 'Elegir fecha'}
                  </div>
                </div>
                {controlFecha && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
                    <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>Hora</span>
                    <input type="time" value={controlHoraInicio} onChange={e => setControlHoraInicio(e.target.value)}
                      style={{ background: 'var(--bg-input)', border: '1.5px solid var(--border-color)', borderRadius: 10, fontFamily: 'var(--mono)', fontWeight: 600, padding: '8px 6px', color: 'var(--text-main)' }} />
                    <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>a</span>
                    <input type="time" value={controlHoraFin} disabled title="Se calcula sola: hora de inicio + 45 min"
                      style={{ background: 'var(--bg-input)', border: '1.5px solid var(--border-color)', borderRadius: 10, fontFamily: 'var(--mono)', fontWeight: 600, padding: '8px 6px', color: 'var(--text-muted)', opacity: 0.75, cursor: 'not-allowed' }} />
                    <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--text-muted)' }}>(+45 min automático)</span>
                  </div>
                )}
                {controlFecha && (
                  <div className={styles.subhint}>
                    Se agenda el control sin nota de evolución (se completa después)
                  </div>
                )}
              </div>

              {/*
                Tratamiento: campo de SOLO LECTURA, al final del formulario.
                Su contenido llega automáticamente desde Receta.tsx (pestaña
                Medicamentos) vía handleTratamientoChange. No se debe permitir
                edición manual aquí — por eso readOnly + disabled.
              */}
              <div className={`${styles.field} ${styles.fieldPlain}`}>
                <div className={styles.flabel}>
                  <i className={`fas fa-prescription-bottle-alt ${styles.ficon}`}></i> Tratamiento
                  {secciones.tratamiento.trim() && <span className={styles.badgeOk}>✓</span>}
                </div>
                <textarea
                  id="sec_tratamiento"
                  rows={2}
                  value={secciones.tratamiento}
                  readOnly
                  disabled
                />
                <div className={styles.subhint}>Este campo se llena solo desde “Recetar” → Medicamentos</div>
              </div>
            </div>
          </div>

          <div className={styles.savebar} ref={editorRef}>
            <div className={`${styles.status} ${listoParaGuardar ? styles.ok : ''}`}>
              {listoParaGuardar
                ? <><b>Listo para guardar</b> · todos los signos vitales completos</>
                : <>Faltan <b>{faltan}</b> {faltan === 1 ? 'signo vital obligatorio' : 'signos vitales obligatorios'}</>}
            </div>
            <button className={`${styles.btnSaveModern} ${shake ? styles.shake : ''}`} disabled={saving} onClick={handleGuardar}>
              <i className="fas fa-save"></i> {saving ? 'Guardando...' : 'Guardar registro clínico'} <kbd>Ctrl + Enter</kbd>
            </button>
          </div>

          <div className={styles.dock}>
            <div className={styles.diagnosisAlert}>
              <i className={`fas fa-diagnoses ${styles.ficon}`}></i>
              <span>
                Diagnóstico: {diagnostico_ant?.trim() ? diagnostico_ant : <span style={{ fontStyle: 'italic', opacity: 0.7 }}>No especificado</span>}
              </span>
            </div>

            {alergiasCombinadas.trim() && (
              <div className={styles.allergyAlert}>
                <i className={`fas fa-allergies ${styles.ficon}`}></i>
                <span>Alergias: {alergiasCombinadas}</span>
              </div>
            )}

            <div className={`${styles.dockBtn} ${styles.exam}`} onClick={() => setDrawerExamOpen(true)}>
              <span className={styles.ico}><FontAwesomeIcon icon={faFlaskVial} /></span>
              Exámenes complementarios <kbd>Alt+E</kbd>
              <span className={`${styles.count} ${examCount ? styles.show : ''}`}>
                {examCount}
              </span>
            </div>

            <div className={`${styles.dockBtn} ${styles.rx}`} onClick={() => setDrawerRxOpen(true)}>
              <span className={styles.ico}><FontAwesomeIcon icon={faCapsules} /></span>
              Recetar <kbd>Alt+R</kbd>
            </div>

            {pacienteIdFinal && (
              <div className={`${styles.dockBtn} ${styles.ia}`} onClick={() => setIaAbierto(true)}>
                <span className={styles.ico}><FontAwesomeIcon icon={faWandMagicSparkles} /></span>
                Asistente IA <kbd>Alt+I</kbd>
              </div>
            )}
          </div>

          {/*
            Examenes SIEMPRE montado (sin `drawerExamOpen && (...)`).
            `isOpen` solo controla si el componente pinta su contenido o
            devuelve null; el estado interno (items, archivos) se conserva
            entre aperturas/cierres porque el componente nunca se desmonta.
          */}
          <Examenes
            ref={examenesRef}
            isOpen={drawerExamOpen}
            onClose={() => setDrawerExamOpen(false)}
            contexto={{
              medico_id: medicoId,
              paciente_id: pacienteIdFinal,
              paciente_nombre: nombrePaciente,
              registro_numero: consultaId ? `#RC-${consultaId}` : '#RC-00128',
              medico_nombre: medicoNombre,
            }}
            onItemsCountChange={setExamCount}
          />

          <Receta
            ref={recetaRef}
            isOpen={drawerRxOpen}
            onClose={() => setDrawerRxOpen(false)}
            pacienteNombre={nombrePaciente}
            pacienteEdad={edadPaciente != null ? String(edadPaciente) : pacienteEdad}
            pacienteCi={pacienteCi}
            alergias={alergiasCombinadas}
            medicoNombre={medicoNombre}
            diagnostico={secciones.diagnostico}
            onTratamientoChange={handleTratamientoChange}
          />
        </div>
      </div>

      {pacienteIdFinal && (
        <AsistenteIAPanel
          subtitulo="Registro en curso"
          introTitulo="¿En qué te ayudo con este registro?"
          introTexto="Veo lo que llevas llenado en el formulario y el historial de este paciente. Puedes pedirme que valore el registro o la medicación, o preguntarme datos de registros anteriores, como el peso. Elige una opción o escribe:"
          sugerencias={SUGERENCIAS_BORRADOR}
          consultar={async (mensajes) => (await chatIAPaciente(pacienteIdFinal, mensajes, construirBorrador())).respuesta}
          abierto={iaAbierto}
          onCerrar={() => setIaAbierto(false)}
        />
      )}

      {calendarioControl.abierto &&
        createPortal(
          <Calendario
            citas={calendarioControl.citas}
            seguimientos={calendarioControl.seguimientos}
            pacientes={calendarioControl.pacientes}
            onClose={calendarioControl.cerrar}
            onConfirmarFecha={(fecha) => {
              setControlFecha(new Date(`${fecha}T00:00:00`));
              calendarioControl.cerrar();
            }}
          />,
          document.body,
        )}
      {calendarioControl.abierto && calendarioControl.loading &&
        createPortal(
          <div className="today-appointments-empty" style={{ position: 'fixed', bottom: 16, right: 16, zIndex: 200 }}>
            Cargando datos del calendario...
          </div>,
          document.body,
        )}
      {calendarioControl.abierto && calendarioControl.error &&
        createPortal(
          <div className="today-appointments-empty" style={{ position: 'fixed', bottom: 16, right: 16, zIndex: 200 }}>
            {calendarioControl.error}
          </div>,
          document.body,
        )}
    </div>
  );
};

export default RegistroClinico;