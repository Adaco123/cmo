import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { Paciente as ApiPaciente } from '../../api/pacientes';
import { downloadRegistroClinicoPdf, downloadConsentimientoPdf, getExpedientePaciente, deleteRegistroCompleto } from '../../api/historialClinico';
import type { RegistroClinico, RegistroCompletoResponse, ExpedientePacienteResponse } from '../../api/historialClinico';
import type { SeguimientoControlResponse } from '../../api/seguimientoControl';
import HistoriaClinica from './RegistroClinico';
import EditarRegistroClinico from './EditarRegistroClinico';
import type { RegistroCompletoUpdateResponse } from '../../api/historialClinico';
import RegistroClinicoDetalle from './RegistroClinicoDetalle';
import Control from './Control';
import AsistenteIAPanel from './AsistenteIAPanel';
import { SUGERENCIAS_HISTORIAL } from './asistenteIASugerencias';
import { chatIAPaciente } from '../../api/ia';
import CrearCita from '../../components/CrearCita.tsx';
import Cobrar from '../../features/pacientes/Cobrar';
import AdjuntarArchivos from './AdjuntarArchivos';
import ArchivosAtencionItem from './ArchivosAtencionItem';
import { getArchivosPorPaciente, type ArchivoResponse } from '../../api/archivos';
import { getRecetasConsultasPaciente, type Receta as RecetaGuardada } from '../../api/recetas';
import { getExamenesConsultasPaciente, type ExamenComplementario } from '../../api/examenesComplementarios';
import styles from './VerPaciente.module.css';
import '../../components/CrearCita.module.css';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useErrorToast } from '../../components/ErrorToastProvider';
import { extractErrorMessage } from '../../utils/errors';
import {
  faCalendarCheck,
  faCirclePlus,
  faStethoscope,
  faExclamationCircle,
  faFileMedicalAlt,
  faSpinner,
  faTriangleExclamation,
  faChevronDown,
  faEllipsisVertical,
  faPen,
  faTrash,
  faDownload,
  faFileSignature,
  faXmark,
  faCloudUploadAlt,
  faWandMagicSparkles,
} from '@fortawesome/free-solid-svg-icons';

interface VerPacienteProps {
  paciente?: ApiPaciente | null;
  onClose?: () => void;
}

/** Extrae un mensaje de error legible de una respuesta de la API, con fallback genérico. */
function formatearFecha(fechaStr: string): string {
  if (!fechaStr) return 'Sin fecha';
  const cleanDate = fechaStr.split('T')[0];
  const fecha = new Date(cleanDate);
  if (isNaN(fecha.getTime())) return fechaStr;

  return new Intl.DateTimeFormat('es-BO', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(fecha);
}

function getRegistroFechaValor(registro: RegistroClinico): number {
  if (!registro.fecha) return 0;
  const fechaHora = `${registro.fecha}${registro.hora ? `T${registro.hora}` : ''}`;
  const valor = Date.parse(fechaHora);
  return Number.isNaN(valor) ? 0 : valor;
}

/** Atención sin registro clínico (creada con "Subir archivos"): sus archivos
 *  adjuntos y sus recetas. Se muestra en el historial como una tarjeta propia. */
interface GrupoArchivos {
  consultaId: number;
  fecha: string;
  archivos: ArchivoResponse[];
  recetas: RecetaGuardada[];
  examenes: ExamenComplementario[];
}

/** Agrupa por consulta los archivos y las recetas que cuelgan directamente de
 *  una consulta SIN registro clínico. Los archivos de los exámenes de un
 *  registro clínico ya se ven dentro de ese registro, así que se excluyen.
 *  Una consulta con recetas pero sin archivos (por haberlos eliminado) sigue
 *  apareciendo. */
function agruparAtencionesSueltas(
  archivos: ArchivoResponse[],
  recetas: RecetaGuardada[],
  examenes: ExamenComplementario[],
  consultaIdsConRegistro: Set<number>,
): GrupoArchivos[] {
  const mapa = new Map<number, GrupoArchivos>();
  const grupoDe = (consultaId: number): GrupoArchivos => {
    let g = mapa.get(consultaId);
    if (!g) {
      g = { consultaId, fecha: '', archivos: [], recetas: [], examenes: [] };
      mapa.set(consultaId, g);
    }
    return g;
  };
  for (const a of archivos) {
    if (a.consulta_id == null || consultaIdsConRegistro.has(a.consulta_id)) continue;
    const g = grupoDe(a.consulta_id);
    g.archivos.push(a);
    if (a.created_at && a.created_at > g.fecha) g.fecha = a.created_at;
  }
  for (const r of recetas) {
    if (r.consulta_id == null || consultaIdsConRegistro.has(r.consulta_id)) continue;
    const g = grupoDe(r.consulta_id);
    g.recetas.push(r);
    const f = r.created_at ?? r.fecha;
    if (f && f > g.fecha) g.fecha = f;
  }
  for (const ex of examenes) {
    if (ex.consulta_id == null || consultaIdsConRegistro.has(ex.consulta_id)) continue;
    const g = grupoDe(ex.consulta_id);
    g.examenes.push(ex);
    const f = ex.created_at ?? ex.fecha;
    if (f && f > g.fecha) g.fecha = f;
  }
  return Array.from(mapa.values());
}

/* ================= SUBCOMPONENTES ================= */

interface PacienteSidebarProps {
  nombrePaciente: string;
  paciente?: ApiPaciente | null;
  alergias: string[];
  onNuevaConsulta: () => void;
  onSubirArchivos: () => void;
  onCrearCita: () => void;
  onConsultaControl: () => void;
  controlDisabled: boolean;
}

const PacienteSidebar: React.FC<PacienteSidebarProps> = ({
  nombrePaciente,
  paciente,
  alergias,
  onNuevaConsulta,
  onSubirArchivos,
  onCrearCita,
  onConsultaControl,
  controlDisabled,
}) => (
  <aside className={styles.sidebar}>
    <div className={styles.pacienteCard}>
      <div className={styles.avatar}>{nombrePaciente.charAt(0) || '?'}</div>
      <h2 className={styles.pacienteNombre}>{nombrePaciente}</h2>
      {paciente?.edad != null && <p className={styles.pacienteMeta}>{paciente.edad} años</p>}
      {paciente?.documento && <p className={styles.pacienteMeta}>Doc: {paciente.documento}</p>}

      <div className={`${styles.alergiaBadge} ${alergias.length > 0 ? styles.alerta : ''}`}>
        <FontAwesomeIcon icon={faTriangleExclamation} />
        {alergias.length > 0 ? alergias.join(', ') : 'Sin alergias registradas'}
      </div>
    </div>

    <div className={styles.acciones}>
      <button type="button" className={styles.accionBtn} onClick={onNuevaConsulta} title="Nueva consulta">
        <FontAwesomeIcon icon={faCirclePlus} />
        <span>Nueva consulta</span>
      </button>
      <button
        type="button"
        className={styles.accionBtn}
        onClick={onSubirArchivos}
        title="Subir archivos o tomar fotos con el celular"
      >
        <FontAwesomeIcon icon={faCloudUploadAlt} />
        <span>Subir archivos</span>
      </button>
      <button type="button" className={styles.accionBtn} onClick={onCrearCita} title="Crear cita">
        <FontAwesomeIcon icon={faCalendarCheck} />
        <span>Crear cita</span>
      </button>
      <button
        type="button"
        className={styles.accionBtn}
        onClick={onConsultaControl}
        title="Consulta control"
        disabled={controlDisabled}
      >
        <FontAwesomeIcon icon={faStethoscope} />
        <span>Consulta control</span>
      </button>
    </div>
  </aside>
);

interface RegistroCardProps {
  registro: RegistroClinico;
  expandido: boolean;
  menuAbierto: boolean;
  onAbrir: (id: number) => void;
  onToggleMenu: (id: number, e: React.MouseEvent) => void;
  onEditar: (id: number) => void;
  onEliminar: (id: number) => void;
  onDescargarPdf: (id: number) => void;
  onDescargarConsentimiento: (id: number) => void;
}

const RegistroCard: React.FC<RegistroCardProps> = React.memo(function RegistroCard({
  registro,
  expandido,
  menuAbierto,
  onAbrir,
  onToggleMenu,
  onEditar,
  onEliminar,
  onDescargarPdf,
  onDescargarConsentimiento,
}) {
  return (
    <div className={styles.timelineItem}>
      <div className={styles.timelineRail}>
        <div className={`${styles.dot} ${expandido ? styles.dotActive : ''}`} />
        <div className={styles.railLine} />
      </div>

      <div className={`${styles.card} ${expandido ? styles.cardExpanded : ''}`}>
        <div className={styles.cardHead} onClick={() => onAbrir(registro.id)}>
          <div className={styles.cardHeadMain}>
            <span className={styles.cardFecha}>
              {formatearFecha(registro.fecha)}
              {registro.hora ? ` · ${registro.hora}` : ''}
            </span>
            <span className={styles.cardTitulo} title={registro.diagnostico || registro.motivo_consulta || undefined}>
              {registro.diagnostico || registro.motivo_consulta || 'Consulta clínica'}
            </span>
            {registro.motivo_consulta && registro.diagnostico && (
              <span className={styles.cardSub} title={registro.motivo_consulta}>{registro.motivo_consulta}</span>
            )}
          </div>

          <div className={styles.cardHeadActions}>
            <button
              type="button"
              className={styles.menuBtn}
              onClick={(e) => onToggleMenu(registro.id, e)}
              aria-label="Más acciones"
            >
              <FontAwesomeIcon icon={faEllipsisVertical} />
            </button>
            {menuAbierto && (
              <div className={styles.menuDropdown} onClick={(e) => e.stopPropagation()}>
                <button type="button" onClick={() => onEditar(registro.id)}>
                  <FontAwesomeIcon icon={faPen} /> Editar
                </button>
                <button type="button" onClick={() => onDescargarPdf(registro.id)}>
                  <FontAwesomeIcon icon={faDownload} /> Descargar PDF
                </button>
                <button type="button" onClick={() => onDescargarConsentimiento(registro.id)}>
                  <FontAwesomeIcon icon={faFileSignature} /> Descargar consentimiento
                </button>
                <button type="button" className={styles.menuDanger} onClick={() => onEliminar(registro.id)}>
                  <FontAwesomeIcon icon={faTrash} /> Eliminar
                </button>
              </div>
            )}
            <FontAwesomeIcon
              icon={faChevronDown}
              className={`${styles.chevron} ${expandido ? styles.chevronOpen : ''}`}
            />
          </div>
        </div>
      </div>
    </div>
  );
});

/* ================= COMPONENTE PRINCIPAL ================= */

const VerPaciente: React.FC<VerPacienteProps> = ({ paciente, onClose }) => {
  const [expediente, setExpediente] = useState<ExpedientePacienteResponse | null>(null);
  const { showError, showSuccess, confirm } = useErrorToast();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showHistoriaClinica, setShowHistoriaClinica] = useState(false);
  const [showCrearCita, setShowCrearCita] = useState(false);
  const [showAdjuntar, setShowAdjuntar] = useState(false);
  // Todos los archivos del paciente; de ahí salen las tarjetas "Archivos
  // adjuntos" del historial (atenciones sin registro clínico).
  // Se guarda junto al id del paciente al que pertenecen: si cambia el
  // paciente, los archivos del anterior no se muestran ni un instante.
  const [adjuntosCargados, setAdjuntosCargados] = useState<
    { pacienteId: number; archivos: ArchivoResponse[]; recetas: RecetaGuardada[]; examenes: ExamenComplementario[] } | null
  >(null);
  const archivosPaciente = useMemo(
    () => (adjuntosCargados && adjuntosCargados.pacienteId === paciente?.id ? adjuntosCargados.archivos : []),
    [adjuntosCargados, paciente?.id],
  );
  const recetasConsultas = useMemo(
    () => (adjuntosCargados && adjuntosCargados.pacienteId === paciente?.id ? adjuntosCargados.recetas : []),
    [adjuntosCargados, paciente?.id],
  );
  const examenesConsultas = useMemo(
    () => (adjuntosCargados && adjuntosCargados.pacienteId === paciente?.id ? adjuntosCargados.examenes : []),
    [adjuntosCargados, paciente?.id],
  );
  const [showControl, setShowControl] = useState(false);
  const [iaAbierto, setIaAbierto] = useState(false);
  const [showCobrar, setShowCobrar] = useState(false);
  const [consultaIdParaCobro, setConsultaIdParaCobro] = useState<number | null>(null);

  const [registroIdDetalle, setRegistroIdDetalle] = useState<number | null>(null);
  // Registro que se está editando (abre EditarRegistroClinico en modal).
  const [registroIdEditando, setRegistroIdEditando] = useState<number | null>(null);
  // Controla la animación de salida del drawer: cuando se pide cerrar, primero
  // se dispara la animación (cerrando = true) y solo al terminar se desmonta
  // (registroIdDetalle = null), para que el drawer salga deslizando hacia la
  // derecha en vez de desaparecer de golpe.
  const [cerrandoDetalle, setCerrandoDetalle] = useState(false);
  const [menuAbiertoId, setMenuAbiertoId] = useState<number | null>(null);

  useEffect(() => {
    if (!paciente?.id) return;
    let isMounted = true;

    const cargarExpediente = async () => {
      try {
        setLoading(true);
        setError(null);
        setExpediente(null);
        const data = await getExpedientePaciente(paciente.id);
        if (isMounted) setExpediente(data);
      } catch (err: unknown) {
        if (isMounted) {
          setError(extractErrorMessage(err, 'No se pudo cargar el expediente clínico del paciente.'));
          setExpediente(null);
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    void cargarExpediente();
    return () => { isMounted = false; };
  }, [paciente?.id]);

  // Subir un contador vuelve a pedir los archivos (p. ej. tras "Subir archivos").
  const [versionArchivos, setVersionArchivos] = useState(0);

  useEffect(() => {
    const pacienteId = paciente?.id;
    if (!pacienteId) return;
    let isMounted = true;

    const cargarArchivos = async () => {
      // Por separado: si fallan las recetas, los archivos igual se muestran (y al revés).
      const [archivosRes, recetasRes, examenesRes] = await Promise.allSettled([
        getArchivosPorPaciente(pacienteId),
        getRecetasConsultasPaciente(pacienteId),
        getExamenesConsultasPaciente(pacienteId),
      ]);
      if (archivosRes.status === 'rejected') {
        console.error('No se pudieron cargar los archivos del paciente', archivosRes.reason);
      }
      if (recetasRes.status === 'rejected') {
        console.error('No se pudieron cargar las recetas de las consultas del paciente', recetasRes.reason);
      }
      if (examenesRes.status === 'rejected') {
        console.error('No se pudieron cargar los exámenes de las consultas del paciente', examenesRes.reason);
      }
      if (!isMounted) return;
      setAdjuntosCargados({
        pacienteId,
        archivos: archivosRes.status === 'fulfilled' ? archivosRes.value : [],
        recetas: recetasRes.status === 'fulfilled' ? recetasRes.value : [],
        examenes: examenesRes.status === 'fulfilled' ? examenesRes.value : [],
      });
    };

    void cargarArchivos();
    return () => { isMounted = false; };
  }, [paciente?.id, versionArchivos]);

  const registros = useMemo(() => expediente?.registros_clinicos || [], [expediente]);

  // Timeline: siempre del más reciente al más antiguo, sin toggle de orden —
  // la lectura cronológica descendente es la que tiene sentido para un timeline.
  const registrosOrdenados = useMemo(
    () => [...registros].sort((a, b) => getRegistroFechaValor(b) - getRegistroFechaValor(a)),
    [registros],
  );

  const registroMasReciente = registrosOrdenados[0] ?? null;

  // Historial = registros clínicos + atenciones con solo archivos, mezclados
  // por fecha (más reciente primero).
  const gruposArchivos = useMemo(
    () => agruparAtencionesSueltas(archivosPaciente, recetasConsultas, examenesConsultas, new Set(registros.map((r) => r.consulta_id))),
    [archivosPaciente, recetasConsultas, examenesConsultas, registros],
  );

  type ItemHistorial =
    | { tipo: 'registro'; clave: string; valor: number; registro: RegistroClinico }
    | { tipo: 'archivos'; clave: string; valor: number; grupo: GrupoArchivos };

  const itemsHistorial = useMemo<ItemHistorial[]>(() => {
    const items: ItemHistorial[] = [
      ...registrosOrdenados.map((registro): ItemHistorial => ({
        tipo: 'registro', clave: `r-${registro.id}`, valor: getRegistroFechaValor(registro), registro,
      })),
      ...gruposArchivos.map((grupo): ItemHistorial => ({
        tipo: 'archivos', clave: `a-${grupo.consultaId}`, valor: Date.parse(grupo.fecha) || 0, grupo,
      })),
    ];
    return items.sort((a, b) => b.valor - a.valor);
  }, [registrosOrdenados, gruposArchivos]);

  const handleArchivoEliminado = useCallback((archivoId: number) => {
    setAdjuntosCargados((prev) =>
      prev ? { ...prev, archivos: prev.archivos.filter((a) => a.id !== archivoId) } : prev,
    );
  }, []);

  const handleExamenActualizado = useCallback((examen: ExamenComplementario) => {
    setAdjuntosCargados((prev) =>
      prev ? { ...prev, examenes: prev.examenes.map((e) => (e.id === examen.id ? examen : e)) } : prev,
    );
  }, []);

  const abrirDetalle = useCallback((id: number) => {
    setRegistroIdDetalle(id);
    setCerrandoDetalle(false);
    setMenuAbiertoId(null);
  }, []);

  // Dispara la animación de salida (derecha) y desmonta el drawer al terminar.
  // 280ms debe coincidir con la duración de .drawerRightOut en el CSS.
  const cerrarDetalle = useCallback(() => {
    setCerrandoDetalle(true);
    window.setTimeout(() => {
      setRegistroIdDetalle(null);
      setCerrandoDetalle(false);
    }, 280);
  }, []);

  const toggleMenu = useCallback((id: number, e: React.MouseEvent) => {
    e.stopPropagation();
    setMenuAbiertoId((prev) => (prev === id ? null : id));
  }, []);

  const handleEditarRegistro = useCallback((registroId: number) => {
    setRegistroIdEditando(registroId);
    setMenuAbiertoId(null);
  }, []);

  // Al guardar la edición: reemplaza ese registro en el timeline en
  // memoria (sin recargar todo el expediente) y cierra el modal.
  const handleRegistroEditado = useCallback((resultado: RegistroCompletoUpdateResponse) => {
    setExpediente((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        registros_clinicos: (prev.registros_clinicos || []).map((r) =>
          r.id === resultado.registro.id ? resultado.registro : r
        ),
      };
    });
    setRegistroIdEditando(null);
  }, []);

  const handleEliminarRegistro = useCallback(async (registroId: number) => {
    setMenuAbiertoId(null);
    const aceptar = await confirm(
      `¿Eliminar el registro clínico #${registroId}? Esta acción no se puede deshacer desde aquí.`,
      { textoAceptar: 'Aceptar', textoCancelar: 'Cancelar' },
    );
    if (!aceptar) return;

    try {
      await deleteRegistroCompleto(registroId);
      setExpediente((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          registros_clinicos: (prev.registros_clinicos || []).filter((r) => r.id !== registroId),
        };
      });
      setRegistroIdDetalle((prev) => (prev === registroId ? null : prev));
      showSuccess('Registro clínico eliminado correctamente');
    } catch (err: unknown) {
      showError(extractErrorMessage(err, 'No se pudo eliminar el registro clínico.'));
    }
  }, [confirm, showError, showSuccess]);

  const handleDescargarPdf = useCallback((registroId: number) => {
    setMenuAbiertoId(null);
    const nombreArchivo= `${paciente?.nombres ?? ''}${paciente?.apellidos ?? ''}${paciente?.documento ?? ''}`
      .replace(/\s+/g, '')
      .replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ]/g, '');
    void downloadRegistroClinicoPdf(registroId, `${nombreArchivo}Reg.pdf`);
  }, [paciente?.nombres, paciente?.apellidos, paciente?.documento]);

  const handleDescargarConsentimiento = useCallback((registroId: number) => {
    setMenuAbiertoId(null);
    const nombreArchivo= `${paciente?.nombres ?? ''}${paciente?.apellidos ?? ''}${paciente?.documento ?? ''}`
      .replace(/\s+/g, '')
      .replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ]/g, '')
    void downloadConsentimientoPdf(registroId, `${nombreArchivo}Consentimiento.pdf`);
  }, [paciente?.nombres, paciente?.apellidos, paciente?.documento]);

  const handleRegistroGuardado = useCallback((resultado: RegistroCompletoResponse) => {
    setExpediente((prev) => {
      if (!prev) return prev;
      return { ...prev, registros_clinicos: [resultado.registro, ...(prev.registros_clinicos || [])] };
    });
    setShowHistoriaClinica(false);
    setConsultaIdParaCobro(resultado.consulta?.id ?? null);
    requestAnimationFrame(() => setShowCobrar(true));
  }, []);

  const handleSeguimientoGuardado = useCallback((_resultado: SeguimientoControlResponse) => {
    setShowControl(false);
    // El seguimiento ya vive dentro del registro clínico correspondiente;
    // si ese registro está expandido, RegistroClinicoDetalle lo vuelve a
    // pedir la próxima vez que se abra. Aquí solo cerramos el formulario.
  }, []);

  const nombrePaciente = paciente ? `${paciente.nombres} ${paciente.apellidos}`.trim() : 'Sin seleccionar';
  const alergias = Array.isArray(paciente?.alergias) ? paciente.alergias : [];

  return (
    <div className={styles.layout} onClick={() => setMenuAbiertoId(null)}>
      {/* ================= COLUMNA IZQUIERDA: FICHA + ACCIONES ================= */}
      <PacienteSidebar
        nombrePaciente={nombrePaciente}
        paciente={paciente}
        alergias={alergias}
        onNuevaConsulta={() => setShowHistoriaClinica(true)}
        onSubirArchivos={() => setShowAdjuntar(true)}
        onCrearCita={() => setShowCrearCita(true)}
        onConsultaControl={() => setShowControl(true)}
        controlDisabled={!registroMasReciente}
      />

      {/* ================= COLUMNA DERECHA: TIMELINE ================= */}
      <main className={styles.main}>
        <div className={styles.mainHead}>
          <div className={styles.tituloFila}>
            <h1>Historial clínico</h1>
            {paciente && (
              <button
                type="button"
                className={styles.btnIA}
                onClick={() => setIaAbierto(true)}
                title="Preguntar a la IA sobre el historial del paciente"
              >
                <FontAwesomeIcon icon={faWandMagicSparkles} /> Asistente IA
              </button>
            )}
          </div>
          <div className={styles.mainHeadRight}>
            <span className={styles.contador}>
              {itemsHistorial.length} {itemsHistorial.length === 1 ? 'consulta' : 'consultas'}
            </span>
            {onClose && (
              <button type="button" className={styles.volverBtn} onClick={onClose} title="Cerrar expediente">
                <FontAwesomeIcon icon={faXmark} />
              </button>
            )}
          </div>
        </div>

        {loading && (
          <div className={styles.emptyState}>
            <FontAwesomeIcon icon={faSpinner} spin />
            <p>Cargando historial...</p>
          </div>
        )}

        {!loading && error && (
          <div className={styles.emptyState}>
            <FontAwesomeIcon icon={faExclamationCircle} />
            <p>{error}</p>
          </div>
        )}

        {!loading && !error && itemsHistorial.length === 0 && (
          <div className={styles.emptyState}>
            <FontAwesomeIcon icon={faFileMedicalAlt} />
            <p>No hay registros clínicos para este paciente todavía.</p>
          </div>
        )}

        {!loading && !error && itemsHistorial.length > 0 && (
          <div className={styles.timeline}>
            {itemsHistorial.map((item) =>
              item.tipo === 'registro' ? (
                <RegistroCard
                  key={item.clave}
                  registro={item.registro}
                  expandido={registroIdDetalle === item.registro.id}
                  menuAbierto={menuAbiertoId === item.registro.id}
                  onAbrir={abrirDetalle}
                  onToggleMenu={toggleMenu}
                  onEditar={handleEditarRegistro}
                  onEliminar={handleEliminarRegistro}
                  onDescargarPdf={handleDescargarPdf}
                  onDescargarConsentimiento={handleDescargarConsentimiento}
                />
              ) : (
                paciente && (
                  <ArchivosAtencionItem
                    key={item.clave}
                    paciente={paciente}
                    archivos={item.grupo.archivos}
                    recetas={item.grupo.recetas}
                    examenes={item.grupo.examenes}
                    fecha={item.grupo.fecha}
                    onEliminado={handleArchivoEliminado}
                    onExamenActualizado={handleExamenActualizado}
                  />
                )
              ),
            )}
          </div>
        )}
      </main>

      {paciente && (
        <AsistenteIAPanel
          key={paciente.id}
          subtitulo="Historial del paciente"
          introTitulo="¿Qué quieres saber de este paciente?"
          introTexto="Tengo a la vista sus registros clínicos: signos vitales, diagnósticos y tratamientos. Pregunta lo que necesites, por ejemplo cuánto pesaba en una consulta anterior, o elige una opción:"
          sugerencias={SUGERENCIAS_HISTORIAL}
          consultar={async (mensajes) => (await chatIAPaciente(paciente.id, mensajes)).respuesta}
          abierto={iaAbierto}
          onCerrar={() => setIaAbierto(false)}
        />
      )}

      {/* ================= MODALES DE CREACIÓN ================= */}
      {/* HistoriaClinica (RegistroClinico.tsx) es un modal autocontenido:
          trae su propio backdrop, wrapper ancho y botón de cerrar, así que
          acá solo se monta condicionalmente. */}
      {showHistoriaClinica && (
        <HistoriaClinica paciente={paciente} onClose={() => setShowHistoriaClinica(false)} onSave={handleRegistroGuardado} />
      )}

      {/* AdjuntarArchivos es un modal autocontenido (trae su propio backdrop
          y botón de cerrar): subir PDF/JPG/PNG sueltos o tomar fotos con el
          celular, igual que "Nueva atención" de pacientes externos. */}
      {showAdjuntar && paciente && (
        <AdjuntarArchivos
          paciente={paciente}
          onClose={() => setShowAdjuntar(false)}
          onGuardado={() => setVersionArchivos((v) => v + 1)}
        />
      )}

      {registroIdEditando !== null && (
        <div className={styles.backdrop} onClick={() => setRegistroIdEditando(null)}>
          <div className={styles.backdropContentWide} onClick={(e) => e.stopPropagation()}>
            <button type="button" className={styles.closeBtn} onClick={() => setRegistroIdEditando(null)}>
              <FontAwesomeIcon icon={faXmark} />
            </button>
            <EditarRegistroClinico
              registroId={registroIdEditando}
              paciente={paciente}
              onClose={() => setRegistroIdEditando(null)}
              onSaved={handleRegistroEditado}
            />
          </div>
        </div>
      )}

      {/* CrearCita es un modal autocontenido: trae su propio backdrop y
          botón de cerrar, así que acá solo se monta condicionalmente,
          sin el wrapper de backdrop/backdropContent/closeBtn que usan
          los demás modales de este archivo. */}
      {showCrearCita && (
        <CrearCita
          paciente={paciente}
          onClose={() => setShowCrearCita(false)}
          onSuccess={() => setShowCrearCita(false)}
        />
      )}

      {/* Control es un modal autocontenido: trae su propio backdrop y
          botón de cerrar, así que acá solo se monta condicionalmente. */}
      {showControl && registroMasReciente && (
        <Control
          registroClinico={registroMasReciente}
          pacienteNombre={nombrePaciente}
          pacienteEdad={paciente?.edad != null ? String(paciente.edad) : '—'}
          pacienteCi={paciente?.documento ?? '—'}
          alergias={alergias.join(', ')}
          onClose={() => setShowControl(false)}
          onSaved={handleSeguimientoGuardado}
        />
      )}

      {/* Cobrar es un modal autocontenido: trae su propio backdrop y
          botón de cerrar, así que acá solo se monta condicionalmente. */}
      {showCobrar && consultaIdParaCobro !== null && (
        <Cobrar
          consultaId={consultaIdParaCobro}
          onClose={() => setShowCobrar(false)}
          onCobrado={() => setShowCobrar(false)}
        />
      )}

      {/* ================= DRAWER: DETALLE DEL REGISTRO CLÍNICO ================= */}
      {/* Modal tipo drawer lateral: entra deslizando de derecha a izquierda y
          sale deslizando de vuelta hacia la derecha antes de desmontarse. */}
      {registroIdDetalle !== null && (
        <div className={styles.backdrop} onClick={cerrarDetalle}>
          <div
            className={`${styles.backdropContentWide} ${styles.drawerRight} ${cerrandoDetalle ? styles.drawerRightClosing : ''}`}
            onClick={(e) => e.stopPropagation()}
          >
            <button type="button" className={styles.closeBtn} onClick={cerrarDetalle}>
              <FontAwesomeIcon icon={faXmark} />
            </button>
            <RegistroClinicoDetalle registroId={registroIdDetalle} paciente={paciente ?? undefined} />
          </div>
        </div>
      )}
    </div>
  );
};

export default VerPaciente;