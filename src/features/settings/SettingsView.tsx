import { useState } from "react";
import type { AppStatus, OllamaModel, VoiceConfig, VoicePermission } from "../../lib/types";

function gb(size?: number): string {
  if (!size) return "—";
  return `${(size / 1024 ** 3).toFixed(1)} GB`;
}

export function SettingsView({
  status,
  models,
  onRefresh,
  onClearSessions,
}: {
  status: AppStatus | null;
  models: OllamaModel[];
  onRefresh: () => void;
  onClearSessions: () => void;
}) {
  const [voiceConfig, setVoiceConfig] = useState<VoiceConfig>({
    enabled: false,
    permission: "unknown",
    continuous: false,
    language: "pt-BR",
  });
  return (
    <div className="page">
      <div className="page-inner">
        <div>
          <h2 className="page-title">Ajustes</h2>
          <p className="page-subtitle">Tudo roda em 127.0.0.1. Nenhuma conversa sai da máquina por padrão.</p>
        </div>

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

        <section className="card">
          <h3>Ferramentas de código</h3>
          <p>
            Com o botão <strong>Ferramentas</strong> ligado no chat, a IA pode ler, buscar, editar, escrever e rodar
            comandos <strong>somente</strong> dentro de <span className="mono">{status?.toolsRoot}</span> — escrita e
            comando pedem sua aprovação a cada vez. Sem o botão ligado, nenhuma ferramenta é oferecida ao modelo.
          </p>
        </section>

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

        <section className="card">
          <h3>Identidade e valores</h3>
          <p>
            O ZAHREL responde com honestidade, respeito e cuidado — sem inventar fato, sem empurrar conteúdo
            religioso em tarefa técnica. O <strong>Modo Caminho</strong> é opcional e liga leitura bíblica,
            devocional e reflexão.
          </p>
        </section>

        <section className="card">
          <h3>Dados locais</h3>
          <p>As conversas ficam no armazenamento local do app. Nesta versão ainda não há SQLite.</p>
          <div style={{ marginTop: 12 }}>
            <button type="button" className="btn" onClick={onClearSessions}>
              apagar conversas locais
            </button>
          </div>
        </section>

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
              onChange={(e) =>
                setVoiceConfig((prev) => ({ ...prev, language: e.target.value }))
              }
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
                onChange={(e) =>
                  setVoiceConfig((prev) => ({ ...prev, continuous: e.target.checked }))
                }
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
              title="Testar microfone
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
      </div>
    </div>
  );
}
