mod commands;
mod knowledge;
mod nvidia;
mod ollama;
mod persona;
mod secret;
mod skills;
mod tools;
mod whisper;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{mpsc, Arc, Mutex};
use std::sync::atomic::AtomicBool;
use std::time::Duration;
use tauri::Manager;

pub struct AppState {
    pub http: reqwest::Client,
    pub ollama_base: String,
    pub skills_root: PathBuf,
    pub cancel: Arc<AtomicBool>,
    /// Base da NVIDIA NIM (reforço em nuvem). A chave vem do ambiente ou do
    /// cofre DPAPI e nunca sai do backend. Fica em Mutex porque a tela de
    /// Ajustes pode salvar/remover a chave sem reabrir o app.
    pub nvidia_base: String,
    pub nvidia_key: Arc<Mutex<Option<String>>>,
    /// Pasta de dados do app (`%APPDATA%\app.zahrel.desktop`).
    pub data_dir: PathBuf,
    /// Notas do usuário lidas/buscadas a cada conversa (ver `knowledge.rs`).
    pub knowledge_root: PathBuf,
    /// Motor e modelos do Whisper local (ver `whisper.rs`).
    pub whisper_root: PathBuf,
    /// Pasta do projeto onde as ferramentas de código podem atuar.
    pub project_root: PathBuf,
    /// Aprovações pendentes: id -> canal para responder (true aprova).
    pub approvals: Arc<Mutex<HashMap<String, mpsc::Sender<bool>>>>,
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

fn resolve_nvidia_key() -> Option<String> {
    std::env::var("NVIDIA_API_KEY")
        .or_else(|_| std::env::var("ZAHREL_NVIDIA_API_KEY"))
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// Pasta de dados do app. Sobrescrevível com `ZAHREL_DATA_DIR` (testes).
fn resolve_data_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("ZAHREL_DATA_DIR") {
        if !dir.trim().is_empty() {
            return PathBuf::from(dir);
        }
    }
    match std::env::var("APPDATA") {
        Ok(appdata) if !appdata.trim().is_empty() => {
            PathBuf::from(appdata).join("app.zahrel.desktop")
        }
        _ => std::env::temp_dir().join("app.zahrel.desktop"),
    }
}

fn resolve_knowledge_root(data_dir: &PathBuf) -> PathBuf {
    if let Ok(dir) = std::env::var("ZAHREL_KNOWLEDGE_DIR") {
        if !dir.trim().is_empty() {
            return PathBuf::from(dir);
        }
    }
    data_dir.join("conhecimento")
}

fn resolve_whisper_root(data_dir: &PathBuf) -> PathBuf {
    if let Ok(dir) = std::env::var("ZAHREL_WHISPER_DIR") {
        if !dir.trim().is_empty() {
            return PathBuf::from(dir);
        }
    }
    data_dir.join("whisper")
}

fn resolve_nvidia_base() -> String {
    std::env::var("ZAHREL_NVIDIA_BASE_URL")
        .ok()
        .map(|v| v.trim().trim_end_matches('/').to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| nvidia::DEFAULT_BASE.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let http = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .build()
        .expect("nao foi possivel criar o cliente HTTP");

    let data_dir = resolve_data_dir();
    // Ambiente tem prioridade; sem ele, o cofre DPAPI gravado em Ajustes.
    let nvidia_key = resolve_nvidia_key().or_else(|| secret::load_key(&data_dir));

    let state = AppState {
        http,
        ollama_base: resolve_ollama_base(),
        skills_root: resolve_skills_root(),
        cancel: Arc::new(AtomicBool::new(false)),
        nvidia_base: resolve_nvidia_base(),
        nvidia_key: Arc::new(Mutex::new(nvidia_key)),
        data_dir: data_dir.clone(),
        knowledge_root: resolve_knowledge_root(&data_dir),
        whisper_root: resolve_whisper_root(&data_dir),
        project_root: tools::resolve_project_root(),
        approvals: Arc::new(Mutex::new(HashMap::new())),
    };

    tauri::Builder::default()
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            commands::app_status,
            commands::list_models,
            commands::list_agents,
            commands::list_tools_globais,
            commands::chat_stream,
            commands::cancel_generation,
            commands::respond_tool_approval,
            commands::set_nvidia_key,
            commands::clear_nvidia_key,
            commands::list_knowledge_notes,
            commands::add_knowledge_note,
            commands::import_knowledge_note,
            commands::delete_knowledge_note,
            commands::open_knowledge_folder,
            commands::whisper_status,
            commands::download_whisper_engine,
            commands::download_whisper_model,
            commands::transcribe_audio,
        ])
        .setup(|app| {
            // Pre-carrega o modelo padrao em segundo plano: a primeira conversa
            // nao espera a carga do disco (~90s). Falhas sao silenciosas — sem
            // modelo local, o chat continua e mostra o erro ao enviar.
            // Desligar: ZAHREL_PRELOAD_MODEL=none (outro modelo: defina o nome).
            let state = app.state::<AppState>();
            let http = state.http.clone();
            let base = state.ollama_base.clone();
            tauri::async_runtime::spawn(async move {
                let model = std::env::var("ZAHREL_PRELOAD_MODEL")
                    .unwrap_or_else(|_| "qwen3.5:9b".to_string());
                let model = model.trim().to_string();
                if model.is_empty() || model.eq_ignore_ascii_case("none") || model == "0" {
                    return;
                }
                let Ok(models) = ollama::list_models(&http, &base).await else {
                    return;
                };
                if !models.iter().any(|m| m.name == model) {
                    return;
                }
                let mut body = serde_json::json!({
                    "model": model,
                    "prompt": "ok",
                    "stream": false,
                    "keep_alive": "30m",
                    "options": {"temperature": 0.1, "num_ctx": 4096, "num_predict": 1},
                });
                if model.starts_with("qwen3") {
                    body["think"] = serde_json::json!(false);
                }
                let _ = http
                    .post(format!("{}/api/generate", base.trim_end_matches('/')))
                    .json(&body)
                    .send()
                    .await;
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("erro ao iniciar o ZAHREL");
}
