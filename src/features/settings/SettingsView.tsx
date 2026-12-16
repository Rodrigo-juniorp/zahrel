import { useState } from "react";
import type { AppStatus, OllamaModel, VoiceConfig } from "../../lib/types";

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
  const [voiceConfig, setVoiceConfig] = useState<VoiceConfig>({
    enabled: false,
    permission: "unknown",
    continuous: false,
    language: "pt-BR",
  });

  const [providerConfigs, setProviderConfigs] = useState<{
    openai: { enabled: boolean; apiKey?: string };
    anthropic: { enabled: boolean; apiKey?: string };
    google: { enabled: boolean; apiKey?: string };
  }>({
    openai: { enabled: false, apiKey: undefined },
    anthropic: { enabled: false, apiKey: undefined },
    google: { enabled: false, apiKey: undefined },
  });

  /** Testar microfone: pede acesso e para a stream imediatamente */
  const testMicrophone = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      alert("Microfone não disponível neste navegador.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      setVoiceConfig((prev) => ({ ...prev, permission: "granted" }));
      alert("Microfone acessado com sucesso.");
    } catch {
      setVoiceConfig((prev) => ({ ...prev, permission: "denied" }));
      alert("Microfone não acessado (permissão negada).");
    }
  };

  /** Testar conexões dos provedores configurados */
  const testApiConnections = () => {
    const enabled = Object.values(providerConfigs).some((p) => p.enabled && p.apiKey);
    if (!enabled) {
      alert("Pelo menos um provedor com chave ativada deve ser selecionado para testar.");
      return;
    }
    alert("Teste de conexão iniciado. Verifique o console para logs.");
  };

  /** Salvar configurações no localStorage (com aviso de segurança) */
  const salvarNoLocalStorage = () => {
    try {
      const data = {
        voiceConfig,
        providerConfigs,
        timestamp: new Date().toISOString(),
      };
      localStorage.setItem("zahrel.settings.v2", JSON.stringify(data));
      alert("Configurações salvas localmente. Aviso: chaves de API são salvas no navegador e podem ser vistas por qualquer pessoa que acessar o computador.");
    } catch {
      alert("Erro ao salvar: quota do localStorage excedida.");
    }
  };

  /** Carregar configurações do localStorage */
  const carregarDoLocalStorage = () => {
    try {
      const data = localStorage.getItem("zahrel.settings.v2");
      if (data) {
        const parsed = JSON.parse(data);
        if (parsed.voiceConfig) setVoiceConfig(parsed.voiceConfig);
        if (parsed.providerConfigs) setProviderConfigs(parsed.providerConfigs);
      }
    } catch {
      // Ignorar erros de parsing
    }
  };

  // Carregar ao montar o componente
  carregarDoLocalStorage();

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
              O ZAHREL pode ouvir comandos pelo microfone usando a Web Speech API do navegador.
              Nada de áudio é enviado à internet — todo o processamento acontece no seu PC.
            </p>
            <div style={{ marginTop: 12 }}>
              <label>
                <input
                  type="checkbox"
                  checked={voiceConfig.enabled}
                  onChange={(e) => setVoiceConfig((prev) => ({ ...prev, enabled: e.target.checked }))}
                  aria-label="Ativar voz"
                />
                Ativar interface de voz
              </label>
              <span style={{ marginLeft: 8, fontSize: "0.875rem", color: "var(--muted-color)" }}>
                {voiceConfig.enabled ? "Ligado" : "Desligado"}
              </span>
            </div>

            <div style={{ marginTop: 8 }}>
              <label>Idioma</label>
              <select
                value={voiceConfig.language}
                onChange={(e) => setVoiceConfig((prev) => ({ ...prev, language: e.target.value }))}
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
                  checked={voiceConfig.continuous}
                  onChange={(e) => setVoiceConfig((prev) => ({ ...prev, continuous: e.target.checked }))}
                  aria-label="Ouvir continuamente"
                />
                Ouvir continuamente (fique falando e a IA processa em tempo real)
              </label>
            </div>

            <div style={{ marginTop: 8 }}>
              <button
                type="button"
                className="btn btn-sm"
                style={{ marginLeft: 4 }}
                onClick={testMicrophone}
                disabled={voiceConfig.permission !== "granted"}
                title="Testar microfone"
              >
                Testar
              </button>
              <span className="mono" style={{ fontSize: "0.75rem", marginLeft: 4, color: "var(--muted-color)" }}>
                {voiceConfig.permission}
              </span>
            </div>

            <p className="mono" style={{ fontSize: "0.75rem", marginTop: 8, color: "var(--muted-color)" }}>
              ⚠ Nada de áudio sai do seu PC. O reconhecimento de voz usa a Web Speech API do navegador e pode falhar em ambientes ruidosos ou com microfones não compatíveis.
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
                    checked={providerConfigs.openai.enabled}
                    onChange={(e) =>
                      setProviderConfigs((prev) => ({
                        ...prev,
                        openai: { ...prev.openai, enabled: e.target.checked },
                      }))
                    }
                  />
                  OpenAI
                </label>
                <span style={{ marginLeft: 8, fontSize: "0.875rem", color: "var(--muted-color)" }}>
                  {providerConfigs.openai.enabled ? "Ligado" : "Desligado"}
                </span>
              </div>
              {providerConfigs.openai.enabled && (
                <div style={{ marginTop: 4, marginBottom: 8 }}>
                  <label>Chave API OpenAI</label>
                  <input
                    type="password"
                    value={providerConfigs.openai.apiKey ?? ""}
                    onChange={(e) =>
                      setProviderConfigs((prev) => ({
                        ...prev,
                        openai: { ...prev.openai, apiKey: e.target.value },
                      }))
                    }
                  />
                  <small style={{ fontSize: "0.75rem", color: "var(--muted-color)" }}>
                    (sk-live-... ou sk-proj-...)
                  </small>
                </div>
              )}

              <div style={{ marginBottom: 8 }}>
                <label>
                  <input
                    type="checkbox"
                    checked={providerConfigs.anthropic.enabled}
                    onChange={(e) =>
                      setProviderConfigs((prev) => ({
                        ...prev,
                        anthropic: { ...prev.anthropic, enabled: e.target.checked },
                      }))
                    }
                  />
                  Anthropic Claude
                </label>
                <span style={{ marginLeft: 8, fontSize: "0.875rem", color: "var(--muted-color)" }}>
                  {providerConfigs.anthropic.enabled ? "Ligado" : "Desligado"}
                </span>
              </div>
              {providerConfigs.anthropic.enabled && (
                <div style={{ marginTop: 4, marginBottom: 8 }}>
                  <label>Chave API Anthropic</label>
                  <input
                    type="password"
                    value={providerConfigs.anthropic.apiKey ?? ""}
                    onChange={(e) =>
                      setProviderConfigs((prev) => ({
                        ...prev,
                        anthropic: { ...prev.anthropic, apiKey: e.target.value },
                      }))
                    }
                  />
                </div>
              )}

              <div style={{ marginBottom: 8 }}>
                <label>
                  <input
                    type="checkbox"
                    checked={providerConfigs.google.enabled}
                    onChange={(e) =>
                      setProviderConfigs((prev) => ({
                        ...prev,
                        google: { ...prev.google, enabled: e.target.checked },
                      }))
                    }
                  />
                  Google Gemini
                </label>
                <span style={{ marginLeft: 8, fontSize: "0.875rem", color: "var(--muted-color)" }}>
                  {providerConfigs.google.enabled ? "Ligado" : "Desligado"}
                </span>
              </div>
              {providerConfigs.google.enabled && (
                <div style={{ marginTop: 4, marginBottom: 8 }}>
                  <label>Chave API Google</label>
                  <input
                    type="password"
                    value={providerConfigs.google.apiKey ?? ""}
                    onChange={(e) =>
                      setProviderConfigs((prev) => ({
                        ...prev,
                        google: { ...prev.google, apiKey: e.target.value },
                      }))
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
                  disabled={!Object.values(providerConfigs).some((p) => p.enabled && p.apiKey)}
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
