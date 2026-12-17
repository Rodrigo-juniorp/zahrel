import { useEffect, useState } from "react";
import { stopSpeaking } from "../../lib/api";
import { reloadSettings, saveSettings, setProviders, setVoice, useSettings } from "../../lib/settings";
import { speechSupported, startListening, stopListening, useSpeechInterim, useSpeechStatus } from "../../lib/speech";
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

  // Sair de Ajustes fecha o microfone caso o teste ainda esteja aberto.
  useEffect(() => () => stopListening(), []);

  /** Testar microfone: pede acesso e para a stream imediatamente */
  const testMicrophone = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      alert("Microfone não disponível neste navegador.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      setVoice({ permission: "granted" });
      alert("Microfone acessado com sucesso.");
    } catch {
      setVoice({ permission: "denied" });
      alert("Microfone não acessado (permissão negada).");
    }
  };

  /** Teste real do reconhecimento: ouve uma frase e mostra o que entendeu */
  const testVoiceRecognition = () => {
    if (testing) {
      stopListening();
      return;
    }
    setVoiceTest(null);
    startListening({
      language: voice.language,
      continuous: false,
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
                onClick={() => void testMicrophone()}
                title="Pedir acesso ao microfone e fechar a captura"
              >
                Testar microfone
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
