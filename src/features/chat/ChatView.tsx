import { useEffect, useRef, useState } from "react";
import { Markdown } from "../../components/Markdown";
import { cancelGeneration, chatStream, isTauri, respondToolApproval, speakText, stopSpeaking } from "../../lib/api";
import { ERROR_MS } from "../../lib/orb/params";
import { setOrbPhase } from "../../lib/orb/signal";
import { setVoice, useVoice } from "../../lib/settings";
import {
  speechSupported,
  startListening,
  stopListening,
  useSpeechInterim,
  useSpeechStatus,
} from "../../lib/speech";
import type { useSessions } from "../../lib/sessions";
import type { AgentPreset, ChatMessage, OllamaModel } from "../../lib/types";

interface ChatViewProps {
  sessions: ReturnType<typeof useSessions>;
  models: OllamaModel[];
  agents: AgentPreset[];
  fallbackModel: string;
}

const SUGGESTIONS = [
  "Explique este projeto e proponha a próxima etapa",
  "Revise um trecho de código Rust quanto a segurança",
  "Monte um plano de estudo de 7 dias para Luau",
  "Resuma este texto em cinco pontos objetivos",
];

export function ChatView({ sessions, models, agents, fallbackModel }: ChatViewProps) {
  const { active, create, appendMessage, patchLast, update, renameSession, searchMessages } = sessions;
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toolsOn, setToolsOn] = useState(false);
  const [thinkOn, setThinkOn] = useState(false);
  const [pendingApproval, setPendingApproval] = useState<{ id: string; tool: string; summary: string } | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchResults, setSearchResults] = useState<ChatMessage[]>([]);
  const [renameTitle, setRenameTitle] = useState("");
  const [renameOpen, setRenameOpen] = useState(false);
  const [confidence, setConfidence] = useState("alta");
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const voice = useVoice();
  const speechStatus = useSpeechStatus();
  const interim = useSpeechInterim();
  const listening = speechStatus === "listening" || speechStatus === "starting";
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const model = active?.model ?? models[0]?.name ?? fallbackModel;
  const agentId = active?.agentId ?? "zahrel";
  const agent = agents.find((a) => a.id === agentId);
  const caminhoOn = agent?.caminho ?? false;

  const lastMessage = active?.messages[active.messages.length - 1];
  const lastContent = lastMessage?.content ?? "";
  const lastThinking = lastMessage?.thinking ?? "";

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [active?.id, active?.messages.length, lastContent, lastThinking]);

  useEffect(() => {
    inputRef.current?.focus();
  }, [active?.id]);

  useEffect(() => {
    // Atualiza confiança baseada na presença de "pensando" ou extensão do conteúdo
    if (lastThinking && lastThinking.length > 100) {
      setConfidence("moderada");
    } else if (lastContent?.length > 200) {
      setConfidence("alta");
    } else if (lastThinking) {
      setConfidence("baixa");
    } else {
      setConfidence("alta");
    }
  }, [lastThinking, lastContent]);

  useEffect(() => {
    if (voice.speakReplies && lastContent && !busy) {
      void speakText(lastContent, voice.language);
    }
  }, [voice.speakReplies, voice.language, lastContent, busy]);

  // Enquanto o microfone está aberto o orbe entra em "listening"; a geração
  // em curso manda mais que o microfone (por isso não sobrescreve busy).
  useEffect(() => {
    if (busy) return;
    setOrbPhase(listening ? "listening" : "idle");
  }, [listening, busy]);

  // Sair da tela fecha o microfone: ele é exclusivo e não pode ficar ligado
  // sem ninguém escutando.
  useEffect(() => () => stopListening(), []);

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
        setInput((prev) => (prev.trim() ? `${prev.replace(/\s+$/, "")} ${text}` : text));
        inputRef.current?.focus();
      },
      onError: (message) => setVoiceError(message),
    });
  }

  useEffect(() => {
    setSearchResults(
      active?.id ? searchMessages(active.id, searchQuery) : [],
    );
  }, [searchQuery, active?.id]);

  async function send(raw: string) {
    const text = raw.trim();
    if (!text || busy) return;

    setBusy(true);
    setError(null);
    setPendingApproval(null);
    setInput("");
    setOrbPhase("thinking");

    let failed = false;
    const fail = (message: string) => {
      failed = true;
      setError(message);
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
        { model, messages: history, system: agent?.system, temperature: 0.1, thinkEnabled: thinkOn, toolsEnabled: toolsOn },
        (event) => {
          if (event.type === "token") {
            if (event.thinking) {
              patchLast(sessionId, (m) => ({ ...m, thinking: (m.thinking ?? "") + event.text }));
            } else {
              setOrbPhase("speaking");
              patchLast(sessionId, (m) => ({ ...m, content: m.content + event.text }));
            }
          } else if (event.type === "approval") {
            setPendingApproval({ id: event.id, tool: event.tool, summary: event.summary });
          } else if (event.type === "error") {
            fail(event.message);
          }
        },
      );
    } catch (err) {
      fail((err as Error).message);
    } finally {
      setPendingApproval(null);
      setBusy(false);
      if (!failed) setOrbPhase("idle");
      // resposta vazia não recebe texto falso no histórico: a bolha mostra
      // "sem resposta do modelo" na renderização (msg-empty)
      inputRef.current?.focus();
    }
  }

  async function stop() {
    if (pendingApproval) {
      void respondToolApproval(pendingApproval.id, false);
      setPendingApproval(null);
    }
    await cancelGeneration();
    setBusy(false);
    setOrbPhase("idle");
  }

  async function respondApproval(approved: boolean) {
    if (!pendingApproval) return;
    const id = pendingApproval.id;
    setPendingApproval(null);
    await respondToolApproval(id, approved);
  }

  function selectModel(next: string) {
    if (active) update(active.id, { model: next });
    else create(next, agentId);
  }

  function selectAgent(next: string) {
    if (active) update(active.id, { agentId: next });
    else create(model, next);
  }

  function toggleCaminho() {
    const next = caminhoOn ? "zahrel" : "caminho";
    selectAgent(next);
  }

  return (
    <div className="chat">
      <header className="topbar">
        <span className="topbar-title serif">{active?.title ?? "Nova conversa"}</span>
        <div className="topbar-spacer" />

        <select
          className="select"
          value={model}
          onChange={(e) => selectModel(e.target.value)}
          aria-label="Modelo"
        >
          {models.length === 0 && <option value={fallbackModel}>{fallbackModel}</option>}
          {models.map((m) => (
            <option key={m.name} value={m.name}>
              {m.name}
            </option>
          ))}
        </select>

        <select
          className="select"
          value={agentId}
          onChange={(e) => selectAgent(e.target.value)}
          aria-label="Agente"
          style={{ maxWidth: 180 }}
        >
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>

        <span className="mono" style={{ fontSize: "0.75rem", marginLeft: 8, color: "var(--muted-color)" }} title="Nível de confiança da última resposta">
          Confiança: {confidence}
        </span>

        <button
          type="button"
          className="toggle"
          aria-pressed={caminhoOn}
          onClick={toggleCaminho}
          title="Modo Caminho: leitura bíblica, devocional e reflexão"
        >
          Caminho
        </button>

        <button
          type="button"
          className="toggle"
          aria-pressed={toolsOn}
          onClick={() => setToolsOn((v) => !v)}
          title="Ferramentas de código: a IA pode ler, editar e rodar comandos na pasta do Zahrel — escrita e comando pedem sua aprovação"
        >
          Ferramentas
        </button>

        <button
          type="button"
          className="toggle"
          aria-pressed={thinkOn}
          onClick={() => setThinkOn((v) => !v)}
          title="Raciocínio do Qwen: desligado responde direto (rápido); ligado pensa passo a passo antes de responder (lento e mais preciso em problemas difíceis)"
        >
          Raciocínio
        </button>

        {/* Botão falar última resposta */}
        {active && lastContent && (
          <button
            type="button"
            className="toggle"
            aria-pressed={voice.speakReplies}
            onClick={() => {
              if (voice.speakReplies) stopSpeaking();
              setVoice({ speakReplies: !voice.speakReplies });
            }}
            title="Ler resposta em voz alta"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M3 9v6h4l5-5-5-5h10l5 5h4V3H3zm13.5 2.5l-7 4.5 7 4.5v-9zM3 3v18h6l5-5V3H3zm17 2h1.5v2h-1.5V5zm-7.5 13.5l-4.5-7 4.5-7H3v18h18v-9z"/>
            </svg>
            Falar
          </button>
        )}

        <button
          type="button"
          className="btn btn-ghost btn-icon"
          onClick={() => create(model, agentId)}
          aria-label="Nova conversa"
          title="Nova conversa"
        >
          +
        </button>

        {/* Buscar mensagens nesta sessão */}
        {active && (
          <div className="search-bar" style={{ marginTop: 8, paddingTop: 8, borderTop: "1px solid var(--border-color)" }}>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && setSearchOpen(!searchOpen)}
              placeholder="Buscar mensagens..."
              className="input search-input"
              aria-label="Buscar mensagens"
              style={{ width: searchOpen ? "250px" : "0px", padding: "4px 8px", fontSize: "0.875rem", border: "1px solid var(--border-color)", borderRadius: "4px", background: "var(--bg-input)", color: "var(--text-color)", transition: "width 0.2s" }}
              onFocus={() => setSearchOpen(true)}
              onBlur={() => setTimeout(() => setSearchOpen(false), 150)}
            />
            {searchOpen && (
              <div style={{ marginTop: 4, maxHeight: 200, overflow: "auto" }}>
                {searchResults.map((msg) => (
                  <div
                    key={`${msg.role}-${msg.content?.slice(0, 40)}`}
                    style={{ padding: "2px 4px", cursor: "pointer", fontSize: "0.8125rem" }}
                    onClick={() => {
                      const scrollTo = active?.messages.findIndex(
                        (m) => m.role === msg.role && m.content === msg.content
                      );
                      if (scrollTo >= 0) {
                        const el = document.querySelector(
                          `.msg-${msg.role}-${active?.id}-${scrollTo}`
                        );
                        if (el) el.scrollIntoView({ behavior: "smooth" });
                      }
                    }}
                  >
                    {msg.content?.slice(0, 60)}${msg.content?.length > 60 ? "…" : ""}…
                  </div>
                ))}
                {!searchResults.length && (
                  <div style={{ padding: "2px 4px", fontSize: "0.8125rem", color: "var(--muted-color)" }}>
                    Nenhum resultado
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Renomear conversa (clicar no título) */}
        {active && (
          <button
            type="button"
            className="toggle"
            style={{ marginLeft: 8, background: "none", border: "none" }}
            onClick={() => setRenameOpen(true)}
            aria-label="Renomear conversa"
            title="Renomear conversa"
          >
            ✎
          </button>
        )}

        {/* Modal de renomear (simples) */}
        {renameOpen && active && (
          <div style={{ marginTop: 8, padding: 8, background: "var(--bg-card)", borderRadius: 4, border: "1px solid var(--border-color)" }}>
            <input
              type="text"
              value={renameTitle}
              onChange={(e) => setRenameTitle(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && (renameSession(active.id, renameTitle), setRenameOpen(false))}
              aria-label="Novo título da conversa"
              style={{ width: "100%", padding: "4px 8px", fontSize: "0.875rem", border: "1px solid var(--border-color)", borderRadius: "4px", background: "var(--bg-input)", color: "var(--text-color)" }}
            />
            <div style={{ marginTop: 4, display: "flex", justifyContent: "flex-end" }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setRenameOpen(false)}
                style={{ marginLeft: 4, padding: "4px 8px" }}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => (renameSession(active.id, renameTitle), setRenameOpen(false))}
                style={{ marginLeft: 4, padding: "4px 8px" }}
              >
                Confirmar
              </button>
            </div>
          </div>
        )}
      </header>

      <div className="messages" ref={scrollRef}>
        {!active || active.messages.length === 0 ? (
          <div className="empty">
            <h1 className="serif">
              O que vamos construir, <em>hoje</em>?
            </h1>
            <p>
              {models.length > 0
                ? `Rodando local com ${models.length} modelo${models.length > 1 ? "s" : ""} via Ollama. Nada sai da sua máquina.`
                : "Nenhum modelo local encontrado. Rode `ollama pull qwen3.5:9b` para começar."}
            </p>
            <div className="suggestions">
              {SUGGESTIONS.map((s) => (
                <button key={s} type="button" className="suggestion" onClick={() => void send(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="messages-inner">
            {active.messages.map((message, index) => {
              const isLast = index === active.messages.length - 1;
              const reasoning = message.thinking ?? "";
              const thinkingLive = busy && isLast && message.content.length === 0;

              return (
                <article
                  key={`${active.id}-${index}`}
                  className={`msg ${message.role === "user" ? "msg-user" : "msg-assistant"}`}
                >
                  <span className="msg-role">{message.role === "user" ? "você" : agent?.name ?? "zahrel"}</span>

                  {message.role === "assistant" && reasoning.trim().length > 0 && (
                    <details className="think" open={thinkingLive}>
                      <summary>
                        raciocínio
                        {thinkingLive && <span className="think-live">pensando…</span>}
                      </summary>
                      <div className={`think-body${thinkingLive ? " is-streaming" : ""}`}>{reasoning}</div>
                    </details>
                  )}

                  <div
                    className={`msg-body${
                      busy && isLast && message.role === "assistant" && message.content ? " is-streaming" : ""
                    }`}
                  >
                    {message.role === "user" ? (
                      message.content
                    ) : message.content.trim() ? (
                      <Markdown content={message.content} />
                    ) : busy && isLast ? null : (
                      // sessão salva sem a resposta (geração interrompida, modelo
                      // que só devolveu raciocínio): não deixar um vazio mudo
                      <span className="msg-empty">sem resposta do modelo</span>
                    )}
                  </div>
                </article>
              );
            })}

            {error && (
              <div className="banner" role="alert">
                <div>
                  <strong>Falha na geração</strong>
                  {error}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {pendingApproval && (
        <div className="banner" role="alert" style={{ margin: "0 16px 12px" }}>
          <div>
            <strong>A IA pediu para executar: {pendingApproval.tool}</strong>
            <div className="mono" style={{ whiteSpace: "pre-wrap", marginTop: 6 }}>
              {pendingApproval.summary}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn" onClick={() => void respondApproval(true)}>
              aprovar
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => void respondApproval(false)}>
              recusar
            </button>
          </div>
        </div>
      )}

      <div className="composer-wrap">
        {voiceError ? (
          <div className="voice-echo is-error" role="alert">
            {voiceError}
          </div>
        ) : listening ? (
          <div className="voice-echo" role="status" aria-live="polite">
            {interim ? `ouvindo… ${interim}` : "ouvindo…"}
          </div>
        ) : null}
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            void send(input);
          }}
        >
          <textarea
            ref={inputRef}
            value={input}
            placeholder="Escreva sua mensagem…"
            rows={1}
            onChange={(e) => {
              setInput(e.target.value);
              e.target.style.height = "auto";
              e.target.style.height = `${Math.min(e.target.scrollHeight, 220)}px`;
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send(input);
              }
            }}
          />
          <div className="composer-actions">
            <span className="tag">{model}</span>
            {caminhoOn && <span className="tag tag-amber">modo caminho</span>}
            <span className="composer-hint">Enter envia · Shift+Enter quebra linha</span>
            {voice.enabled && (voice.engine === "whisper" ? isTauri : speechSupported()) && (
              <button
                type="button"
                className={`mic${listening ? " is-on" : ""}`}
                aria-pressed={listening}
                aria-label={listening ? "Parar de ouvir" : "Falar com o ZAHREL"}
                title={
                  listening
                    ? "Parar de ouvir"
                    : "Falar: transcreve sua voz para o campo (Web Speech API do navegador)"
                }
                onClick={toggleMic}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <rect x="9" y="3" width="6" height="11" rx="3" />
                  <path d="M5 11a7 7 0 0 0 14 0M12 18v3" strokeLinecap="round" />
                </svg>
              </button>
            )}
            {busy ? (
              <button type="button" className="btn" onClick={() => void stop()}>
                parar
              </button>
            ) : (
              <button type="submit" className="send" disabled={!input.trim()} aria-label="Enviar">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M4 12h15M13 6l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
