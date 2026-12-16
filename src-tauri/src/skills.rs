use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
pub struct SkillSummary {
    pub name: String,
    pub description: String,
    pub path: String,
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

        let (name, description) = std::fs::read_to_string(&manifest)
            .ok()
            .and_then(|text| parse_front_matter(&text))
            .unwrap_or((fallback_name.clone(), String::new()));

        skills.push(SkillSummary {
            name,
            description,
            path: format!("skills/{fallback_name}"),
        });
    }

    skills.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    skills
}

/// Front-matter minimo: `name:` e `description:` entre as primeiras linhas.
fn parse_front_matter(text: &str) -> Option<(String, String)> {
    let mut name = None;
    let mut description = None;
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
        }
    }

    match (name, description) {
        (Some(name), Some(description)) => Some((name, description)),
        (Some(name), None) => Some((name, String::new())),
        _ => None,
    }
}

fn clean(value: &str) -> String {
    value
        .trim()
        .trim_matches(|c| c == '"' || c == '\'')
        .to_string()
}
