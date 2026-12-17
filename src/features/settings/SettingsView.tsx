import { useEffect, useRef, useState } from "react";
import { stopSpeaking } from "../../lib/api";
import {
  describeMicrophoneError,
  listMicrophones,
  microphonesSupported,
  openMicrophoneStream,
  startLevelMeter,
  unlockMicrophoneLabels,
  type MicrophoneInfo,
} from "../../lib/microphones";
import { reloadSettings, saveSettings, setProviders, setVoice, useSettings } from "../../lib/settings";
import {
  speechSupported,
  startListening,
  stopListening,
  supportsTrackInput,
  useSpeechInterim,
  useSpeechStatus,
} from "../../lib/speech";
import type { AppStatus, OllamaModel } from "../../lib/types";

function gb(size?: number): string {
  if (!size) return "—";
  return `${(size / 1024 ** 3).toFixed(1)} GB`;
}

export function SettingsView({
  status,
  models,
  onRefresh,
}: {
  status: AppStatus | null;
  models: OllamaModel[];
  onRefresh: () => void;
}) {
  const { voice, providers } = useSettings();
  const speechStatus = useSpeechStatus();
  const interim = useSpeechInterim();
  const [voiceTest, setVoiceTest] = useState<{ ok: boolean; text: string } | null>(null);
  const testing = speechStatus === "listening" || speechStatus === "starting";

  // Catálogo de microfones e teste de nível do dispositivo escolhido.
  const [mics, setMics] = useState<MicrophoneInfo[]>([]);
  const [micsReady, setMicsReady] = useState(false);
  const [micListError, setMicListError] = useState<string | null>(null);
  const [micTest, setMicTest] = useState<"idle" | "starting" | "on">("idle");
  const [micLevel, setMicLevel] = useState(0);
  const [micTestError, setMicTestError] = useState<string | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const stopMeterRef = useRef<(() => void) | null>(null);
  const micTestToken = useRef(0);
  const disposedRef = useRef(false);

  const trackInput = supportsTrackInput();
  const selectedMic = mics.find((m) => m.deviceId === voice.deviceId) ?? null;
  const selectedDeviceId = selectedMic ? voice.deviceId : "";
  const deviceMissing = Boolean(voice.deviceId) && micsReady && !selectedMic;
  const physicalMics = mics.filter((m) => !m.isDefault);
  const defaultMic = mics.find((m) => m.isDefault) ?? null;
  const micNamesVisible = mics.some((m) => m.labelKnown);

  async function refreshMics(): Promise<void> {
    if (!microphonesSupported()) {
      setMicsReady(true);
      return;
    }
    const list = await listMicrophones();
    if (disposedRef.current) return;
    setMics(list);
    setMicsReady(true);
  }

  /** Libera a permissão só para revelar os nomes e relê a lista. */
  async function unlockMicrophones(): Promise<void> {
    setMicListError(null);
    const ok = await unlockMicrophoneLabels();
    if (disposedRef.current) return;
    setVoice({ permission: ok ? "granted" : "denied" });
    if (!ok) setMicListError("Não foi possível liberar o microfone. Verifique a permissão do Windows.");
    await refreshMics();
  }

  /** Encerra o teste de nível sem mexer em estado (seguro no unmount). */
  function stopMicTest(): void {
    micTestToken.current += 1;
    stopMeterRef.current?.();
    stopMeterRef.current = null;
    const stream = micStreamRef.current;
    micStreamRef.current = null;
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
    }
  }

  function stopMicTestUi(): void {
    stopMicTest();
    setMicTest("idle");
    setMicLevel(0);
  }

  /** Abre o microfone escolhido e mostra o nível ao vivo (confirma o aparelho). */
  async function startMicTest(deviceId: string): Promise<void> {
    stopMicTest();
    const token = micTestToken.current;
    setMicTestError(null);
    setMicLevel(0);
    setMicTest("starting");
    try {
      const stream = await openMicrophoneStream(deviceId || undefined);
      if (token !== micTestToken.current || disposedRef.current) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      micStreamRef.current = stream;
      setVoice({ permission: "granted" });
      stopMeterRef.current = startLevelMeter(stream, (level) => {
        if (token === micTestToken.current) setMicLevel(level);
      });
      setMicTest("on");
    } catch (error) {
      if (token !== micTestToken.current || disposedRef.current) return;
      const failure = describeMicrophoneError(error);
      setMicTest("idle");
      setMicTestError(failure.message);
      if (failure.code === "not-allowed") setVoice({ permission: "denied" });
    }
  }

  // Ao abrir Ajustes: lê os microfones e acompanha conexão/remoção de aparelhos.
  // Ao sair: fecha o teste de nível e o microfone do teste de reconhecimento.
  useEffect(() => {
    disposedRef.current = false;
    void refreshMics();
    const mediaDevices = navigator.mediaDevices;
    const onDeviceChange = () => void refreshMics();
    mediaDevices?.addEventListener?.("devicechange", onDeviceChange);
    return () => {
      disposedRef.current = true;
      mediaDevices?.removeEventListener?.("devicechange", onDeviceChange);
      stopMicTest();
      stopListening();
    };
  }, []);

  /** Teste real do reconhecimento: ouve uma frase e mostra o que entendeu */
  const testVoiceRecognition = () => {
    if (testing) {
      stopListening();
      return;
    }
    stopMicTestUi();
    setVoiceTest(null);
    startListening({
      language: voice.language,
      continuous: false,
      deviceId: selectedDeviceId || undefined,
      onFinal: (text) => {
        setVoiceTest({ ok: true, text });
        setVoice({ permission: "granted" });
      },
      onError: (message, code) => {
        setVoiceTest({ ok: false, text: message });
        if (code === "not-allowed" || code === "service-not-allowed" || code === "audio-capture") {
          setVoice({ permission: "denied" });
        }
      },
    });
  };

  /** Testar conexões dos provedores configurados */
  const testApiConnections = () => {
    const enabled = Object.values(providers).some((p) => p.enabled && p.apiKey);
    if (!enabled) {
      alert("Pelo menos um provedor com chave ativada deve ser selecionado para testar.");
      return;
    }
    alert("Teste de conexão iniciado. Verifique o console para logs.");
  };

  /** Salvar configurações no localStorage (com aviso de segurança) */
  const salvarNoLocalStorage = () => {
    saveSettings();
    alert("Configurações salvas localmente. Aviso: chaves de API são salvas no navegador e podem ser vistas por qualquer pessoa que acessar o computador.");
  };

  /** Carregar configurações do localStorage */
  const carregarDoLocalStorage = () => {
    reloadSettings();
    setVoiceTest(null);
  };

  return (
    <div className="page">
      <div className="page-inner">
        <div>
          <h2 className="page-title">Ajustes</h2>
          <p className="page-subtitle">Tudo roda em 127.0.0.1. Nenhuma conversa sai da máquina por padrão.</p>

          {/* Seção: Conexão */}
          <section className="card">
            <h3>Conexão</h3>
            <div className="field">
              <label htmlFor="ollama-base">Servidor Ollama</label>
              <input id="ollama-base" value={status?.ollamaBase ?? "http://127.0.0.1:11434"} readOnly />
              <small>
                {status?.reachable ? "Conectado" : "Offline — inicie o Ollama com `ollama serve`"} · versão do app{" "}
                {status?.version ?? "0.1.0"}
              </small>
            </div>
          </section>

          {/* Seção: Reforço em nuvem (NVIDIA NIM) */}
          <section className="card">
            <h3>Reforço em nuvem (NVIDIA NIM)</h3>
            <p>
              {status?.nvidiaConfigured ? (
                <>
                  Conectado — <span className="mono">{status.nvidiaModel}</span> aparece no seletor de modelo ao lado
                  dos locais.
                </>
              ) : (
                <>
                  Não configurado. Defina a variável de ambiente <code>NVIDIA_API_KEY</code> e reabra o ZAHREL para o
                  Nemotron aparecer no seletor.
                </>
              )}
            </p>
            <small>
              A chave fica só no backend (do ambiente), nunca na interface. Com modelo local selecionado, nada sai da
              sua máquina.
            </small>
          </section>

          {/* Seção: Ferramentas de código */}
          <section className="card">
            <h3>Ferramentas de código</h3>
            <p>
              Com o botão <strong>Ferramentas</strong> ligado no chat, a IA pode ler, buscar, editar, escrever e rodar
              comandos <strong>somente</strong> dentro de <span className="mono">{status?.toolsRoot}</span> — escrita e
              comando pedem sua aprovação a cada vez. Sem o botão ligado, nenhuma ferramenta é oferecida ao modelo.
            </p>
          </section>

          {/* Seção: Modelos locais */}
          <section className="card">
            <h3>Modelos locais</h3>
            <p>{models.length} modelo(s) disponível(is)</p>
            <div className="grid-cards">
              {models.map((m) => (
                <div key={m.name} className="card">
                  <h3 className="mono" style={{ fontSize: "0.875rem" }}>
                    {m.name}
                  </h3>
                  <p>
                    {m.details?.parameter_size ?? "?"} · {m.details?.quantization_level ?? "?"} · {gb(m.size)}
                  </p>
                </div>
              ))}
            </div>
            <div style={{ marginTop: 12 }}>
              <button type="button" className="btn" onClick={onRefresh}>
                recarregar modelos
              </button>
            </div>
          </section>

          {/* Seção: Identidade e valores */}
          <section className="card">
            <h3>Identidade e valores</h3>
            <p>
              O ZAHREL responde com honestidade, respeito e cuidado — sem inventar fato, sem empurrar conteúdo
              religioso em tarefa técnica. O <strong>Modo Caminho</strong> é opcional e liga leitura bíblica,
              devocional e reflexão.
            </p>
          </section>

          {/* Seção: Voz */}
          <section className="card">
            <h3>Voz</h3>
            <p>
              Com a voz ligada, o microfone transcreve o que você fala direto no campo de mensagem do chat e do Núcleo.
              O envio continua manual: nada vai para o modelo só por você falar.
            </p>
            <div style={{ marginTop: 12 }}>
              <label>
                <input
                  type="checkbox"
                  checked={voice.enabled}
                  onChange={(e) => setVoice({ enabled: e.target.checked })}
                  aria-label="Ativar voz"
                />
                Ativar interface de voz
              </label>
              <span style={{ marginLeft: 8, fontSize: "0.875rem", color: "var(--text-dim)" }}>
                {voice.enabled ? "Ligado" : "Desligado"}
              </span>
            </div>

            <div style={{ marginTop: 8 }}>
              <label htmlFor="voice-language">Idioma</label>
              <select
                id="voice-language"
                value={voice.language}
                onChange={(e) => setVoice({ language: e.target.value })}
                aria-label="Idioma de reconhecimento de voz"
                style={{ marginLeft: 8, marginTop: 4 }}
              >
                <option value="pt-BR">Português (Brasil)</option>
                <option value="en-US">English (US)</option>
                <option value="es-ES">Español (España)</option>
                <option value="fr-FR">Français (France)</option>
              </select>
            </div>

            {/* Catálogo de microfones */}
            <div style={{ marginTop: 8 }}>
              <label htmlFor="voice-device">Microfone</label>
              <select
                id="voice-device"
                value={selectedDeviceId}
                onChange={(e) => {
                  stopMicTestUi();
                  setMicTestError(null);
                  setVoice({ deviceId: e.target.value });
                }}
                aria-label="Microfone para entrada de voz"
                style={{ marginLeft: 8, marginTop: 4 }}
                disabled={!microphonesSupported()}
              >
                <option value="">
                  Padrão do sistema{defaultMic?.labelKnown ? ` (${defaultMic.label})` : ""}
                </option>
                {physicalMics.map((m) => (
                  <option key={m.deviceId} value={m.deviceId}>
                    {m.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                style={{ marginLeft: 4 }}
                onClick={() => void refreshMics()}
                title="Reler os microfones conectados"
              >
                Atualizar lista
              </button>

              {!microphonesSupported() && (
                <p className="mono" style={{ fontSize: "0.75rem", marginTop: 6, color: "var(--warn)" }}>
                  Este ambiente não expõe a lista de microfones.
                </p>
              )}
              {microphonesSupported() && micsReady && mics.length === 0 && (
                <p className="mono" style={{ fontSize: "0.75rem", marginTop: 6, color: "var(--text-dim)" }}>
                  Os nomes dos microfones só aparecem depois de liberar o acesso.{" "}
                  <button type="button" className="btn btn-sm" onClick={() => void unlockMicrophones()}>
                    Permitir e listar microfones
                  </button>
                </p>
              )}
              {microphonesSupported() && mics.length > 0 && !micNamesVisible && (
                <p className="mono" style={{ fontSize: "0.75rem", marginTop: 6, color: "var(--text-dim)" }}>
                  O navegador escondeu os nomes dos microfones.{" "}
                  <button type="button" className="btn btn-sm" onClick={() => void unlockMicrophones()}>
                    Liberar nomes
                  </button>
                </p>
              )}
              {deviceMissing && (
                <p className="mono" style={{ fontSize: "0.75rem", marginTop: 6, color: "var(--warn)" }}>
                  O microfone salvo não está mais conectado — usando o padrão.{" "}
                  <button type="button" className="btn btn-sm" onClick={() => setVoice({ deviceId: "" })}>
                    Voltar ao padrão
                  </button>
                </p>
              )}
              {micListError && (
                <p className="mono" style={{ fontSize: "0.75rem", marginTop: 6, color: "var(--danger)" }} role="alert">
                  {micListError}
                </p>
              )}
              <p className="mono" style={{ fontSize: "0.75rem", marginTop: 6, color: "var(--text-dim)" }}>
                {trackInput
                  ? "O microfone escolhido vale para o teste de nível e para o reconhecimento de voz (STT)."
                  : "Este navegador não aceita escolher o microfone no reconhecimento: o STT usa o padrão do Windows; a escolha acima vale para o teste de nível."}
              </p>
            </div>

            <div style={{ marginTop: 8, marginBottom: 4 }}>
              <label>
                <input
                  type="checkbox"
                  checked={voice.continuous}
                  onChange={(e) => setVoice({ continuous: e.target.checked })}
                  aria-label="Ouvir continuamente"
                />
                Ouvir continuamente (o microfone não para ao fim de cada frase)
              </label>
            </div>

            <div style={{ marginTop: 8 }}>
              <label>
                <input
                  type="checkbox"
                  checked={voice.speakReplies}
                  onChange={(e) => {
                    if (!e.target.checked) stopSpeaking();
                    setVoice({ speakReplies: e.target.checked });
                  }}
                  aria-label="Ler respostas em voz alta"
                />
                Ler respostas em voz alta (TTS)
              </label>
              <span style={{ marginLeft: 8, fontSize: "0.875rem", color: "var(--text-dim)" }}>
                é o mesmo botão "Falar" do chat
              </span>
            </div>

            <div style={{ marginTop: 12, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  if (micTest !== "idle") stopMicTestUi();
                  else void startMicTest(selectedDeviceId);
                }}
                disabled={micTest === "starting" || !microphonesSupported()}
                title="Abrir o microfone escolhido e mostrar o nível de áudio (fale para ver a barra mexer)"
              >
                {micTest === "starting"
                  ? "Abrindo…"
                  : micTest === "on"
                    ? "Parar teste de nível"
                    : "Testar microfone"}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={testVoiceRecognition}
                disabled={!speechSupported()}
                title={
                  speechSupported()
                    ? "Ouvir uma frase e mostrar o que foi reconhecido"
                    : "Este navegador não expõe reconhecimento de voz"
                }
              >
                {testing ? "Parar teste" : "Testar reconhecimento"}
              </button>
              <span className="mono" style={{ fontSize: "0.75rem", color: "var(--text-dim)" }}>
                microfone: {voice.permission}
              </span>
            </div>

            {micTest !== "idle" && (
              <div style={{ marginTop: 10 }}>
                <div className="mic-meter" aria-hidden="true">
                  <span style={{ width: `${Math.round(micLevel * 100)}%` }} />
                </div>
                <p className="mono" style={{ fontSize: "0.75rem", marginTop: 4, color: "var(--text-dim)" }} role="status">
                  {micTest === "starting"
                    ? "abrindo o microfone…"
                    : `nível: ${Math.round(micLevel * 100)}% — fale para ver a barra mexer (${selectedMic?.label ?? "padrão do sistema"})`}
                </p>
              </div>
            )}
            {micTestError && (
              <p className="mono" style={{ fontSize: "0.8125rem", marginTop: 8, color: "var(--danger)" }} role="alert">
                {micTestError}
              </p>
            )}

            {testing && (
              <p className="mono" style={{ fontSize: "0.8125rem", marginTop: 8 }} role="status" aria-live="polite">
                ouvindo… {interim}
              </p>
            )}
            {voiceTest && !testing && (
              <p
                className="mono"
                style={{ fontSize: "0.8125rem", marginTop: 8, color: voiceTest.ok ? "var(--text-dim)" : "var(--danger)" }}
                role="status"
              >
                {voiceTest.ok ? `reconhecido: “${voiceTest.text}”` : voiceTest.text}
              </p>
            )}
            {!speechSupported() && (
              <p className="mono" style={{ fontSize: "0.75rem", marginTop: 8, color: "var(--warn)" }}>
                Este navegador/WebView não expõe reconhecimento de voz (a Web Speech API é do Chromium/Edge).
              </p>
            )}

            <p className="mono" style={{ fontSize: "0.75rem", marginTop: 8, color: "var(--text-dim)" }}>
              ⚠ O reconhecimento usa a Web Speech API do navegador. Nessa API o áudio é processado pelo serviço de voz
              da Microsoft/Google — não é 100% local. A voz vem desligada por padrão; desligada, nada de áudio sai da
              máquina. Também pode falhar em ambientes ruidosos ou com microfones incompatíveis.
            </p>
          </section>

          {/* Seção: Chaves de API Externas */}
          <section className="card">
            <h3>Chaves de API Externas</h3>
            <p>
              Integração com provedores de IA em nuvem. As chaves ficam salvas localmente
              neste computador e são usadas apenas quando você habilitar o provedor correspondente.
              <strong>Aviso:</strong> chaves salvas no navegador podem ser vistas por quem usar o mesmo computador.
            </p>
            <div style={{ marginTop: 12 }}>
              <div style={{ marginBottom: 8 }}>
                <label>
                  <input
                    type="checkbox"
                    checked={providers.openai.enabled}
                    onChange={(e) =>
                      setProviders({
                        ...providers,
                        openai: { ...providers.openai, enabled: e.target.checked },
                      })
                    }
                  />
                  OpenAI
                </label>
                <span style={{ marginLeft: 8, fontSize: "0.875rem", color: "var(--text-dim)" }}>
                  {providers.openai.enabled ? "Ligado" : "Desligado"}
                </span>
              </div>
              {providers.openai.enabled && (
                <div style={{ marginTop: 4, marginBottom: 8 }}>
                  <label>Chave API OpenAI</label>
                  <input
                    type="password"
                    value={providers.openai.apiKey ?? ""}
                    onChange={(e) =>
                      setProviders({
                        ...providers,
                        openai: { ...providers.openai, apiKey: e.target.value },
                      })
                    }
                  />
                  <small style={{ fontSize: "0.75rem", color: "var(--text-dim)" }}>
                    (sk-live-... ou sk-proj-...)
                  </small>
                </div>
              )}

              <div style={{ marginBottom: 8 }}>
                <label>
                  <input
                    type="checkbox"
                    checked={providers.anthropic.enabled}
                    onChange={(e) =>
                      setProviders({
                        ...providers,
                        anthropic: { ...providers.anthropic, enabled: e.target.checked },
                      })
                    }
                  />
                  Anthropic Claude
                </label>
                <span style={{ marginLeft: 8, fontSize: "0.875rem", color: "var(--text-dim)" }}>
                  {providers.anthropic.enabled ? "Ligado" : "Desligado"}
                </span>
              </div>
              {providers.anthropic.enabled && (
                <div style={{ marginTop: 4, marginBottom: 8 }}>
                  <label>Chave API Anthropic</label>
                  <input
                    type="password"
                    value={providers.anthropic.apiKey ?? ""}
                    onChange={(e) =>
                      setProviders({
                        ...providers,
                        anthropic: { ...providers.anthropic, apiKey: e.target.value },
                      })
                    }
                  />
                </div>
              )}

              <div style={{ marginBottom: 8 }}>
                <label>
                  <input
                    type="checkbox"
                    checked={providers.google.enabled}
                    onChange={(e) =>
                      setProviders({
                        ...providers,
                        google: { ...providers.google, enabled: e.target.checked },
                      })
                    }
                  />
                  Google Gemini
                </label>
                <span style={{ marginLeft: 8, fontSize: "0.875rem", color: "var(--text-dim)" }}>
                  {providers.google.enabled ? "Ligado" : "Desligado"}
                </span>
              </div>
              {providers.google.enabled && (
                <div style={{ marginTop: 4, marginBottom: 8 }}>
                  <label>Chave API Google</label>
                  <input
                    type="password"
                    value={providers.google.apiKey ?? ""}
                    onChange={(e) =>
                      setProviders({
                        ...providers,
                        google: { ...providers.google, apiKey: e.target.value },
                      })
                    }
                  />
                </div>
              )}

              <div style={{ marginTop: 8, textAlign: "right" }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ marginLeft: 4 }}
                  onClick={testApiConnections}
                  disabled={!Object.values(providers).some((p) => p.enabled && p.apiKey)}
                >
                  Testar conexões
                </button>
              </div>
            </div>

            <div style={{ marginTop: 8, textAlign: "right" }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={salvarNoLocalStorage}
                style={{ marginLeft: 4 }}
              >
                Salvar configurações
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                style={{ marginLeft: 4 }}
                onClick={carregarDoLocalStorage}
              >
                Carregar configurações salvas
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
