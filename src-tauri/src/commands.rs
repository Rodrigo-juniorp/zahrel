use crate::ollama::{self, ChatRequest, OllamaModel, StreamEvent};
use crate::persona::{self, AgentPreset};
use crate::skills::{self, SkillSummary};
use crate::AppState;
use serde::Serialize;
use std::sync::atomic::Ordering;
use tauri::ipc::Channel;
use tauri::State;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppStatus {
    pub version: String,
    pub ollama_base: String,
    pub reachable: bool,
    pub skills_root: String,
}

#[tauri::command]
pub async fn app_status(state: State<'_, AppState>) -> Result<AppStatus, String> {
    Ok(AppStatus {
        version: env!("CARGO_PKG_VERSION").to_string(),
        ollama_base: state.ollama_base.clone(),
        reachable: ollama::is_reachable(&state.http, &state.ollama_base).await,
        skills_root: state.skills_root.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub async fn list_models(state: State<'_, AppState>) -> Result<Vec<OllamaModel>, String> {
    ollama::list_models(&state.http, &state.ollama_base).await
}

#[tauri::command]
pub fn list_agents() -> Vec<AgentPreset> {
    persona::presets()
}

#[tauri::command]
pub fn list_skills(state: State<'_, AppState>) -> Vec<SkillSummary> {
    skills::load_all(&state.skills_root)
}

#[tauri::command]
pub async fn chat_stream(
    state: State<'_, AppState>,
    request: ChatRequest,
    on_event: Channel<StreamEvent>,
) -> Result<(), String> {
    state.cancel.store(false, Ordering::Relaxed);

    ollama::chat(
        &state.http,
        &state.ollama_base,
        request,
        state.cancel.as_ref(),
        |event| {
            let _ = on_event.send(event);
        },
    )
    .await
}

#[tauri::command]
pub fn cancel_generation(state: State<'_, AppState>) {
    state.cancel.store(true, Ordering::Relaxed);
}
