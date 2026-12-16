import type { SkillSummary } from "../../lib/types";

export function SkillsView({ skills, root }: { skills: SkillSummary[]; root: string }) {
  return (
    <div className="page">
      <div className="page-inner">
        <div>
          <h2 className="page-title">Skills</h2>
          <p className="page-subtitle">
            Cada skill é uma pasta com um <code>SKILL.md</code> — front-matter com <code>name</code> e{" "}
            <code>description</code>, depois as instruções. É o mesmo formato usado pelo OpenCode, Claude e pelo repo
            do Emil Kowalski, então dá para importar de fora sem conversão. Com <code>always: true</code> no
            front-matter, o corpo da skill é injetado no prompt de toda conversa — é assim que se alimenta o modelo.
          </p>
        </div>

        <div className="card">
          <h3>Repositório local</h3>
          <p className="mono" style={{ fontSize: "0.8125rem" }}>
            {root || "skills/"}
          </p>
          <p>{skills.length} skill{skills.length === 1 ? "" : "s"} carregada{skills.length === 1 ? "" : "s"}</p>
        </div>

        <div className="grid-cards">
          {skills.map((skill) => (
            <article key={skill.path} className="card">
              <h3>{skill.name}</h3>
              <p>{skill.description}</p>
              <div className="card-meta">
                <span className="tag">{skill.path}</span>
                {skill.always && <span className="tag">sempre ativa</span>}
              </div>
            </article>
          ))}
        </div>

        {skills.length === 0 && (
          <div className="banner">
            <div>
              <strong>Nenhuma skill encontrada</strong>
              Crie <code>skills/minha-skill/SKILL.md</code> com front-matter <code>name</code> e{" "}
              <code>description</code>. O núcleo lê a pasta na inicialização.
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
