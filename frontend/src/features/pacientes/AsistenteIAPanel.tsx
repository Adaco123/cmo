import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
  faWandMagicSparkles, faXmark, faPaperPlane, faCopy, faCheck,
  faPenToSquare, faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons';
import type { MensajeIA } from '../../api/ia';
import { useErrorToast } from '../../components/ErrorToastProvider';
import type { SugerenciaIA } from './asistenteIASugerencias';
import styles from './AsistenteIAPanel.module.css';

interface Props {
  titulo?: string;
  subtitulo: string;
  introTitulo: string;
  introTexto: string;
  sugerencias: SugerenciaIA[];
  consultar: (mensajes: MensajeIA[]) => Promise<string>;
  abierto: boolean;
  onCerrar: () => void;
}

const MAX_CARACTERES = 2000;

const BotonCopiar: React.FC<{ texto: string }> = ({ texto }) => {
  const [copiado, setCopiado] = useState(false);

  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 1800);
    } catch {
      setCopiado(false);
    }
  };

  return (
    <button type="button" className={styles.btnCopiar} onClick={copiar}>
      <FontAwesomeIcon icon={copiado ? faCheck : faCopy} /> {copiado ? 'Copiado' : 'Copiar'}
    </button>
  );
};

const AsistenteIAPanel: React.FC<Props> = ({
  titulo = 'Asistente IA',
  subtitulo,
  introTitulo,
  introTexto,
  sugerencias,
  consultar,
  abierto,
  onCerrar,
}) => {
  const { showErrorFrom, confirm } = useErrorToast();
  const [mensajes, setMensajes] = useState<MensajeIA[]>([]);
  const [entrada, setEntrada] = useState('');
  const [cargando, setCargando] = useState(false);
  const finRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    finRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [mensajes, cargando]);

  useEffect(() => {
    if (!abierto) return;
    const t = setTimeout(() => textareaRef.current?.focus(), 320);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCerrar();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [abierto, onCerrar]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 150)}px`;
  }, [entrada]);

  const enviar = async (texto: string) => {
    const limpio = texto.trim();
    if (!limpio || cargando) return;

    const anteriores = mensajes;
    const nuevos: MensajeIA[] = [...anteriores, { role: 'user', content: limpio }];
    setMensajes(nuevos);
    setEntrada('');
    setCargando(true);

    try {
      const respuesta = await consultar(nuevos);
      setMensajes([...nuevos, { role: 'assistant', content: respuesta }]);
    } catch (err) {
      setMensajes(anteriores);
      setEntrada((actual) => actual || limpio);
      showErrorFrom(err, 'No se pudo consultar a la IA.');
    } finally {
      setCargando(false);
    }
  };

  const nuevaConversacion = async () => {
    if (mensajes.length === 0 || cargando) return;
    const acepto = await confirm('¿Borrar esta conversación y empezar una nueva?', {
      textoAceptar: 'Sí, borrar',
    });
    if (acepto) {
      setMensajes([]);
      setEntrada('');
    }
  };

  const onKeyDownEntrada = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    e.stopPropagation();
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void enviar(entrada);
    }
  };

  return createPortal(
    <aside
      className={`${styles.panel} ${abierto ? styles.abierto : ''}`}
      aria-label="Asistente de IA"
      aria-hidden={!abierto}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className={styles.topbar}>
        <div className={styles.mark}>
          <FontAwesomeIcon icon={faWandMagicSparkles} />
        </div>
        <div className={styles.brandTexto}>
          <span className={styles.titulo}>{titulo}</span>
          <span className={styles.subtitulo}>{subtitulo}</span>
        </div>
        <button
          type="button"
          className={styles.btnRedondo}
          onClick={nuevaConversacion}
          disabled={mensajes.length === 0 || cargando}
          title="Nueva conversación"
          aria-label="Nueva conversación"
        >
          <FontAwesomeIcon icon={faPenToSquare} />
        </button>
        <button
          type="button"
          className={styles.btnRedondo}
          onClick={onCerrar}
          title="Cerrar"
          aria-label="Cerrar asistente"
        >
          <FontAwesomeIcon icon={faXmark} />
        </button>
      </div>

      <div className={styles.conversacion}>
        {mensajes.length === 0 && !cargando && (
          <div className={styles.card}>
            <div className={styles.flabel}>
              <FontAwesomeIcon icon={faWandMagicSparkles} className={styles.ficon} />
              {introTitulo}
            </div>
            <p className={styles.vacioTexto}>{introTexto}</p>
            <div className={styles.chips}>
              {sugerencias.map((s) => (
                <button
                  key={s.etiqueta}
                  type="button"
                  className={styles.chip}
                  onClick={() => void enviar(s.pregunta)}
                >
                  {s.etiqueta}
                </button>
              ))}
            </div>
          </div>
        )}

        {mensajes.map((m, i) =>
          m.role === 'user' ? (
            <div key={i} className={styles.filaUsuario}>
              <div className={styles.burbujaUsuario}>{m.content}</div>
            </div>
          ) : (
            <div key={i} className={`${styles.card} ${styles.tarjetaIA}`}>
              <div className={styles.pk}>
                <FontAwesomeIcon icon={faWandMagicSparkles} className={styles.ficon} /> Respuesta de la IA
              </div>
              <div className={styles.markdown}>
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    a: ({ children, href }) => (
                      <a href={href} target="_blank" rel="noopener noreferrer">
                        {children}
                      </a>
                    ),
                    table: ({ children }) => (
                      <div className={styles.tablaWrap}>
                        <table>{children}</table>
                      </div>
                    ),
                  }}
                >
                  {m.content}
                </ReactMarkdown>
              </div>
              <div className={styles.accionesMensaje}>
                <BotonCopiar texto={m.content} />
              </div>
            </div>
          ),
        )}

        {cargando && (
          <div className={styles.pensando} role="status" aria-label="La IA está respondiendo">
            <span className={styles.punto} />
            <span className={styles.punto} />
            <span className={styles.punto} />
            <span className={styles.pensandoTexto}>Pensando…</span>
          </div>
        )}

        <div ref={finRef} />
      </div>

      <div className={styles.footer}>
        <div className={styles.field}>
          <div className={styles.entradaFila}>
            <textarea
              ref={textareaRef}
              className={styles.entrada}
              rows={1}
              maxLength={MAX_CARACTERES}
              placeholder="Escribe tu pregunta…"
              value={entrada}
              onChange={(e) => setEntrada(e.target.value)}
              onKeyDown={onKeyDownEntrada}
              disabled={cargando}
            />
            <button
              type="button"
              className={styles.btnEnviar}
              onClick={() => void enviar(entrada)}
              disabled={cargando || entrada.trim().length === 0}
            >
              <FontAwesomeIcon icon={faPaperPlane} /> <span className={styles.btnEnviarTexto}>Enviar</span>
            </button>
          </div>
          <div className={styles.subhint}>
            <kbd>Enter</kbd> envía · <kbd>Shift</kbd>+<kbd>Enter</kbd> salta de línea
          </div>
          <div className={styles.aviso}>
            <FontAwesomeIcon icon={faTriangleExclamation} /> La IA puede equivocarse: la decisión clínica es
            tuya. No escribas nombre ni documento del paciente.
          </div>
        </div>
      </div>
    </aside>,
    document.body,
  );
};

export default AsistenteIAPanel;