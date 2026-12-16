use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
pub struct SkillSummary {
    pub name: String,
    pub description: String,
    pub path: String,
    /// Skill marcada com `always: true` no front-matter: o corpo dela é
    /// injetado no system prompt de toda conversa (ver `load_always_bodies`).
    pub always: bool,
    /// Categoria livre (ex.: "code", "research", "analysis") — usada para filtrar
    /// quais skills ficam disponíveis para cada modo de agente.
    pub categoria: String,
}

/// Corpo de uma skill sempre ativa, pronto para entrar no prompt.
#[derive(Debug, Clone)]
pub struct SkillBody {
    pub name: String,
    pub body: String,
}

/// Le uma pasta de skills no formato `skills/<nome>/SKILL.md`.
pub fn load_all(root: &Path) -> Vec<SkillSummary> {
    let mut skills = Vec::new();

    let Ok(entries) = std::fs::read_dir(root) else {
        return skills;
    };

    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }

        let manifest = dir.join("SKILL.md");
        if !manifest.is_file() {
            continue;
        }

        let fallback_name = dir
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_default();

        let (name, description, always, categoria) = std::fs::read_to_string(&manifest)
            .ok()
            .and_then(|text| parse_front_matter(&text))
            .unwrap_or((fallback_name.clone(), String::new(), false, String::new()));

        skills.push(SkillSummary {
            name,
            description,
            path: format!("skills/{fallback_name}"),
            always,
            categoria: categoria.trim().to_string().to_lowercase(),
        });
    }

    skills.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    skills
}

/// Lê o corpo (sem front-matter) das skills com `always: true`, em ordem de
/// nome, respeitando um teto total de caracteres. É este texto que alimenta
/// o modelo em toda conversa — skill sem `always` continua só listada na UI.
pub fn load_always_bodies(root: &Path, max_total_chars: usize) -> Vec<SkillBody> {
    let mut bodies = Vec::new();
    let mut used = 0usize;

    for summary in load_all(root).into_iter().filter(|s| s.always) {
        if used >= max_total_chars {
            break;
        }
        let Some(dir_name) = Path::new(&summary.path).file_name() else {
            continue;
        };
        let Ok(text) = std::fs::read_to_string(root.join(dir_name).join("SKILL.md")) else {
            continue;
        };
        let mut body = strip_front_matter(&text).trim().to_string();
        if body.is_empty() {
            continue;
        }
        let budget = max_total_chars - used;
        if body.chars().count() > budget {
            body = body.chars().take(budget).collect();
        }
        used += body.chars().count();
        bodies.push(SkillBody {
            name: summary.name,
            body,
        });
    }

    bodies
}

/// Remove o bloco `--- ... ---` inicial, se houver, e devolve o restante.
fn strip_front_matter(text: &str) -> &str {
    let mut seen_open = false;
    let mut offset = 0usize;

    for line in text.lines() {
        let line_len = line.len() + 1; // + \n
        if line.trim() == "---" {
            if seen_open {
                return text[offset + line_len..].trim_start();
            }
            seen_open = true;
        } else if !seen_open && !line.trim().is_empty() {
            return text; // sem front-matter: corpo é o texto inteiro
        }
        offset += line_len;
    }

    text
}

/// Front-matter minimo: `name:`, `description:`, `always:` e `categoria:` entre as primeiras linhas.
fn parse_front_matter(text: &str) -> Option<(String, String, bool, String)> {
    let mut name = None;
    let mut description = None;
    let mut always = false;
    let mut categoria = String::new();
    let mut inside = false;

    for line in text.lines().take(40) {
        let trimmed = line.trim();

        if trimmed == "---" {
            if inside {
                break;
            }
            inside = true;
            continue;
        }

        if !inside {
            if trimmed.is_empty() {
                continue;
            }
            return None;
        }

        if let Some(value) = trimmed.strip_prefix("name:") {
            name = Some(clean(value));
        } else if let Some(value) = trimmed.strip_prefix("description:") {
            description = Some(clean(value));
        } else if let Some(value) = trimmed.strip_prefix("always:") {
            always = matches!(clean(value).to_lowercase().as_str(), "true" | "1" | "yes" | "sim");
        } else if let Some(value) = trimmed.strip_prefix("categoria:") {
            categoria = clean(value);
        }
    }

    match (name, description) {
        (Some(name), Some(description)) => Some((name, description, always, categoria)),
        (Some(name), None) => Some((name, String::new(), always, categoria)),
        _ => None,
    }
}

fn clean(value: &str) -> String {
    value
        .trim()
        .trim_matches(|c| c == '"' || c == '\'')
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    const COM_FRONT: &str = "---\nname: precisao\ndescription: Ser preciso\nalways: true\n---\n# Corpo\nNão invente.\n";

    #[test]
    fn le_always_do_front_matter() {
        let (name, description, always, _) = parse_front_matter(COM_FRONT).expect("front-matter válido");
        assert_eq!(name, "precisao");
        assert_eq!(description, "Ser preciso");
        assert!(always);
    }

    #[test]
    fn sem_always_fica_false() {
        let text = "---\nname: x\ndescription: y\n---\ncorpo\n";
        let (_, _, always, _) = parse_front_matter(text).expect("front-matter válido");
        assert!(!always);
    }

    #[test]
    fn strip_remove_o_bloco_inicial() {
        assert_eq!(strip_front_matter(COM_FRONT).trim(), "# Corpo\nNão invente.");
    }

    #[test]
    fn strip_sem_front_matter_devolve_o_texto() {
        assert_eq!(strip_front_matter("# Título\ntexto\n"), "# Título\ntexto\n");
    }

    #[test]
    fn load_always_bodies_so_traz_always_e_respeita_o_teto() {
        let root = std::env::temp_dir().join(format!("zahrel-skills-test-{}", std::process::id()));
        let sempre = root.join("sempre");
        let comum = root.join("comum");
        std::fs::create_dir_all(&sempre).expect("criar pasta");
        std::fs::create_dir_all(&comum).expect("criar pasta");
        std::fs::write(
            sempre.join("SKILL.md"),
            "---\nname: sempre\ndescription: d\nalways: true\n---\nCORPO-SEMPRE\n",
        )
        .expect("escrever skill");
        std::fs::write(
            comum.join("SKILL.md"),
            "---\nname: comum\ndescription: d\n---\nCORPO-COMUM\n",
        )
        .expect("escrever skill");

        let bodies = load_always_bodies(&root, 12_000);
        assert_eq!(bodies.len(), 1);
        assert_eq!(bodies[0].name, "sempre");
        assert_eq!(bodies[0].body, "CORPO-SEMPRE");

        let cortado = load_always_bodies(&root, 5);
        assert_eq!(cortado[0].body.chars().count(), 5);

        let _ = std::fs::remove_dir_all(&root);
    }
}
