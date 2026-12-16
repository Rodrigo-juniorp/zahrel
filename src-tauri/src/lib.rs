mod commands;
mod ollama;
mod persona;
mod skills;

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

pub struct AppState {
    pub http: reqwest::Client,
    pub ollama_base: String,
    pub skills_root: PathBuf,
    pub cancel: Arc<AtomicBool>,
}

fn resolve_skills_root() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidate = dir.join("skills");
            if candidate.is_dir() {
                return candidate;
            }
        }
    }

    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("skills")
}

fn resolve_ollama_base() -> String {
    std::env::var("ZAHREL_OLLAMA_HOST")
        .or_else(|_| std::env::var("OLLAMA_HOST"))
        .map(|value| {
            if value.starts_with("http://") || value.starts_with("https://") {
                value
            } else {
                format!("http://{value}")
            }
        })
        .unwrap_or_else(|_| "http://127.0.0.1:11434".to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let http = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .build()
        .expect("nao foi possivel criar o cliente HTTP");

    let state = AppState {
        http,
        ollama_base: resolve_ollama_base(),
        skills_root: resolve_skills_root(),
        cancel: Arc::new(AtomicBool::new(false)),
    };

    tauri::Builder::default()
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            commands::app_status,
            commands::list_models,
            commands::list_agents,
            commands::list_skills,
            commands::chat_stream,
            commands::cancel_generation,
        ])
        .run(tauri::generate_context!())
        .expect("erro ao iniciar o ZAHREL");
}
