import { useEffect, useRef, useState } from "react";
import { Orb } from "../../components/Orb";
import { cancelGeneration, chatStream, isTauri } from "../../lib/api";
import { ERROR_MS } from "../../lib/orb/params";
import { setOrbPhase, useOrbPhase } from "../../lib/orb/signal";
import { useVoice } from "../../lib/settings";
import {
  speechSupported,
  startListening,
  stopListening,
  useSpeechInterim,
  useSpeechStatus,
} from "../../lib/speech";
import type { useSessions } from "../../lib/sessions";
import type { AgentPreset, AppStatus, ChatMessage, OllamaModel } from "../../lib/types";

/**
 * Tela Núcleo — HUD adaptado do modo de voz do OpenUltron (Apache 2.0, ver
 * NOTICE): anéis orbitais em SVG girando ao redor do orbe neural, painéis
 * laterais recolhíveis com cantos marcados, relógio e barra de comando.
 *
 * Voz: o microfone é o STT do navegador (ver src/lib/speech.ts), opcional e
 * desligado por padrão em Ajustes. Falar enche a barra; enviar continua sendo
 * um ato explícito (a tecla Enter ou o botão) — voz nunca envia sozinha.
 * A referência (OpenUltron) usava um servidor Python de STT/TTS que não foi
 * portado; o TTS das respostas fica no botão "Falar" do chat.
 */

interface NucleoProps {
  sessions: ReturnType<typeof useSessions>;
  models: OllamaModel[];
  agents: AgentPreset[];
  fallbackModel: string;
  status: AppStatus | null;
  skillsCount: number;
}

const FOLDED_KEY = "zahrel.hud.folded.v1";

const STATUS_TEXT: Record<string, string> = {
  idle: "Em espera",
  listening: "Ouvindo",
  thinking: "Pensando",
  speaking: "Falando",
  error: "Falha",
};

function loadFolded(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(FOLDED_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

export function NucleoView({ sessions, models, agents, fallbackModel, status, skillsCount }: NucleoProps) {
  const { active, create, appendMessage, patchLast } = sessions;
  const phase = useOrbPhase();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [folded, setFolded] = useState<Record<string, boolean>>(loadFolded);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const voice = useVoice();
  const speechStatus = useSpeechStatus();
  const interim = useSpeechInterim();
  const listening = speechStatus === "listening" || speechStatus === "starting";
  const inputRef = useRef<HTMLInputElement>(null);
  const logRef = useRef<HTMLDivElement>(null);

  const model = active?.model ?? models[0]?.name ?? fallbackModel;
  const agentId = active?.agentId ?? "zahrel";
  const agent = agents.find((a) => a.id === agentId);
  const caminhoOn = agent?.caminho ?? false;

  const messages = active?.messages ?? [];
  const last = messages[messages.length - 1];
  const lastContent = last?.content ?? "";
  const lastThinking = last?.thinking ?? "";

  // relógio do cabeçalho: só existe enquanto esta tela está montada
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // (Removido um efeito que sincronizava `listaConversas` consigo mesmo: ele
  // dependia de um array recriado a cada execução, o que gerava loop de
  // renderização — "Maximum update depth exceeded" — só por abrir o Núcleo.
  // A lista de sessões já vem pronta de `sessions`.)

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [active?.id, messages.length, lastContent, lastThinking]);

  // O microfone é exclusivo: sair da tela fecha.
  useEffect(() => () => stopListening(), []);

  useEffect(() => {
    if (busy) return;
    setOrbPhase(listening ? "listening" : "idle");
  }, [listening, busy]);

  function toggleMic() {
    if (listening) {
      stopListening();
      return;
    }
    setVoiceError(null);
    startListening({
      language: voice.language,
      continuous: voice.continuous,
      deviceId: voice.deviceId || undefined,
      engine: voice.engine,
      whisperModel: voice.whisperModel,
      onFinal: (text) => {
        setDraft((prev) => (prev.trim() ? `${prev.replace(/\s+$/, "")} ${text}` : text));
        inputRef.current?.focus();
      },
      onError: (message) => setVoiceError(message),
    });
  }

  function fold(key: string) {
    setFolded((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem(FOLDED_KEY, JSON.stringify(next));
      } catch {
        // sem persistência: o painel volta aberto na próxima visita
      }
      return next;
    });
  }

  async function send(raw: string) {
    const text = raw.trim();
    if (!text || busy) return;

    setBusy(true);
    setNotice(null);
    setDraft("");
    setOrbPhase("thinking");

    let failed = false;
    const fail = (message: string) => {
      failed = true;
      setNotice(message);
      setOrbPhase("error");
      window.setTimeout(() => setOrbPhase("idle"), ERROR_MS);
    };

    const current = active ?? create(model, agentId);
    const sessionId = current.id;
    const userMessage: ChatMessage = { role: "user", content: text };
    const history = [...current.messages, userMessage].filter((m) => m.content.trim().length > 0);

    appendMessage(sessionId, userMessage);
    appendMessage(sessionId, { role: "assistant", content: "" });

    try {
      await chatStream(
        { model, messages: history, system: agent?.system, temperature: 0.1 },
        (event) => {
          if (event.type === "token") {
            if (event.thinking) {
              patchLast(sessionId, (m) => ({ ...m, thinking: (m.thinking ?? "") + event.text }));
            } else {
              setOrbPhase("speaking");
              patchLast(sessionId, (m) => ({ ...m, content: m.content + event.text }));
            }
          } else if (event.type === "error") {
            fail(event.message);
          }
        },
      );
    } catch (err) {
      fail((err as Error).message);
    } finally {
      setBusy(false);
      if (!failed) setOrbPhase("idle");
      inputRef.current?.focus();
    }
  }

  async function stop() {
    await cancelGeneration();
    setBusy(false);
    setOrbPhase("idle");
  }

  function onCore() {
    if (busy) void stop();
    else inputRef.current?.focus();
  }

  const liveCaption = busy
    ? (lastContent || lastThinking).replace(/\s+/g, " ").trim().slice(-110)
    : listening
      ? interim
      : "";

  return (
    <div className={`hud hud-${phase}`}>
      <div className="hud-grid" aria-hidden="true" />

      <header className="hud-top">
        <div>
          <div className="hud-brand">ZAHREL</div>
          <div className="hud-sub">
            núcleo neural · {status?.reachable ? "online" : "ollama offline"}
          </div>
          <div className="hud-credit">hud adaptado do OpenUltron · apache 2.0</div>
        </div>
        <div className="hud-clock" aria-label="Hora atual">
          <span>
            {now.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
          </span>
          <small>
            {now.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "short" })}
          </small>
        </div>
      </header>

      <main className="hud-stage">
        <aside className={`hud-panel hud-log${folded.log ? " folded" : ""}`} aria-label="Transcrição">
          <button
            type="button"
            className="hud-fold"
            onClick={() => fold("log")}
            aria-expanded={!folded.log}
          >
            <h2>Transcrição</h2>
            <span aria-hidden="true">{folded.log ? "▸" : "▾"}</span>
          </button>
          <div ref={logRef} className="hud-log-body" aria-live="polite" hidden={folded.log}>
            {messages.length === 0 && (
              <p className="hud-hint">Digite um comando na barra abaixo ou toque no núcleo para escrever.</p>
            )}
            {messages.map((m, i) => {
              const isLast = i === messages.length - 1;
              const streaming = busy && isLast && m.role === "assistant";
              return (
                <p key={`${active?.id}-${i}`} className={`hud-line ${m.role === "user" ? "user" : "assistant"}`}>
                  <b>{m.role === "user" ? "Você" : agent?.name ?? "ZAHREL"}</b>
                  {streaming && !m.content && !m.thinking ? (
                    <span className="hud-dots" aria-label="pensando">···</span>
                  ) : (
                    m.content || (
                      <span className="hud-hint">
                        {streaming && m.thinking ? "pensando…" : "sem resposta do modelo"}
                      </span>
                    )
                  )}
                </p>
              );
            })}
            {notice && <p className="hud-line system">{notice}</p>}
            {voiceError && <p className="hud-line system">{voiceError}</p>}
          </div>
        </aside>

        <div className="hud-core-wrap">
          <button
            type="button"
            className="hud-core"
            onClick={onCore}
            aria-label={busy ? "Interromper resposta" : "Escrever comando"}
          >
            <svg viewBox="0 0 400 400" className="hud-rings" aria-hidden="true">
              <g className="hud-r1"><circle cx="200" cy="200" r="192" strokeWidth="9" strokeDasharray="1.4 5.3" opacity=".55" /></g>
              <g className="hud-r1"><circle cx="200" cy="200" r="192" strokeWidth="16" strokeDasharray="2.5 98" /></g>
              <g className="hud-r2"><circle cx="200" cy="200" r="172" strokeWidth="2.5" strokeDasharray="290 70" /></g>
              <g className="hud-r3"><circle cx="200" cy="200" r="156" strokeWidth="7" strokeDasharray="38 13" opacity=".3" /></g>
              <g className="hud-r4"><circle cx="200" cy="200" r="140" strokeWidth="1.5" strokeDasharray="210 230" /></g>
              <g className="hud-r5"><circle cx="200" cy="200" r="124" strokeWidth="3" strokeDasharray="60 120" opacity=".8" /></g>
              <circle cx="200" cy="200" r="112" strokeWidth="1" opacity=".5" />
              <g className="hud-spin"><circle cx="200" cy="200" r="132" strokeWidth="4" strokeDasharray="90 740" /></g>
            </svg>
            <Orb phase={phase} />
          </button>
          <div className="hud-status" role="status">
            <span className="hud-dot" />
            {STATUS_TEXT[phase] ?? phase}
          </div>
          <p className="hud-live" aria-live="polite">
            {liveCaption ? `“${liveCaption}”` : listening && !busy ? "ouvindo…" : ""}
          </p>
        </div>

        <aside className={`hud-panel hud-sys${folded.sys ? " folded" : ""}`} aria-label="Status do sistema">
          <button
            type="button"
            className="hud-fold"
            onClick={() => fold("sys")}
            aria-expanded={!folded.sys}
          >
            <h2>Sistema</h2>
            <span aria-hidden="true">{folded.sys ? "▸" : "▾"}</span>
          </button>
          <div hidden={folded.sys}>
            <dl>
              <dt>Cérebro</dt>
              <dd>{model || "—"}</dd>
              <dt>Agente</dt>
              <dd>{agent?.name ?? agentId}</dd>
              <dt>Caminho</dt>
              <dd>{caminhoOn ? "ativo" : "desligado"}</dd>
              <dt>Ollama</dt>
              <dd>{status?.reachable ? `conectado · ${status.ollamaBase}` : "offline"}</dd>
              <dt>Skills</dt>
              <dd>{skillsCount} carregada{skillsCount === 1 ? "" : "s"}</dd>
              <dt>Mensagens</dt>
              <dd>{messages.length} nesta conversa</dd>
            </dl>
          </div>
        </aside>
      </main>

      <form
        className="hud-bar"
        onSubmit={(e) => {
          e.preventDefault();
          void send(draft);
        }}
      >
        <label className="sr-only" htmlFor="hud-input">
          Comando para o ZAHREL
        </label>
        <input
          id="hud-input"
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Digite um comando…"
          autoComplete="off"
        />
        {voice.enabled && (voice.engine === "whisper" ? isTauri : speechSupported()) && (
          <button
            type="button"
            className={`hud-mic${listening ? " is-on" : ""}`}
            aria-pressed={listening}
            aria-label={listening ? "Parar de ouvir" : "Falar com o ZAHREL"}
            title={listening ? "Parar de ouvir" : "Falar: transcreve sua voz para a barra"}
            onClick={toggleMic}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <rect x="9" y="3" width="6" height="11" rx="3" />
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3" strokeLinecap="round" />
            </svg>
          </button>
        )}
        {busy ? (
          <button type="button" className="send" onClick={() => void stop()} aria-label="Parar">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <rect x="5" y="5" width="14" height="14" rx="2" />
            </svg>
          </button>
        ) : (
          <button type="submit" className="send" disabled={!draft.trim()} aria-label="Enviar">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M4 12h15M13 6l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
      </form>
    </div>
  );
}
