import type { AgentPreset, AgentMode } from "../../lib/types";

export function AgentsView({
  agents,
  onUse,
  onModeChange,
}: {
  agents: AgentPreset[];
  onUse: (agentId: string) => void;
  onModeChange: (modo: AgentMode) => void;
}) {
  const modulos: AgentMode[] = ["standard", "tool-use", "research", "code"];

  return (
    <div className="page">
      <div className="page-inner">
        <div>
          <h2 className="page-title">Agentes</h2>
          <p className="page-subtitle">
            Um agente é um preset: instruções, ferramentas permitidas e skills. Os presets abaixo vêm embutidos no
            núcleo Rust; na etapa 2 eles passam a ser criados e editados por você.
          </p>
        </div>

        <div>
          <h3>Modo Agente</h3>
          <div className="grid-cards">
            {modulos.map((modo) => {
              const isActive = modo === agents[0]?.modulo;
              let tagClass = "tag-amber";
              if (modo === "tool-use") tagClass = "tag-cyan";
              else if (modo === "research") tagClass = "tag-green";
              else if (modo === "code") tagClass = "tag-purple";
              const btnClasses = ["btn", isActive && "active", tagClass].filter(
                (c) => c != null,
              ).join(" ");
              return (
                <button
                  key={modo}
                  type="button"
                  className={btnClasses}
                  onClick={() => onModeChange(modo)}
                >
                  {modo}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid-cards">
          {agents.map((agent) => (
            <article key={agent.id} className="card">
              <h3>{agent.name}</h3>
              <p>{agent.description}</p>
              <div className="card-meta">
                <span className="tag">{agent.id}</span>
                {agent.caminho && <span className="tag tag-amber">caminho</span>}
                <span className="tag">{agent.modulo}</span>
              </div>
              <div style={{ marginTop: 12 }}>
                <button type="button" className="btn" onClick={() => onUse(agent.id)}>
                  usar na conversa
                </button>
              </div>
            </article>
          ))}
        </div>

        <div className="banner">
          <div>
            <strong>Próximo passo</strong>
            Criar agentes com ferramentas próprias (arquivos, shell, web) e escolher quais skills cada um pode
            carregar.
          </div>
        </div>
      </div>
    </div>
  );
}