use crate::knowledge::{self, KnowledgeNote};
use crate::nvidia;
use crate::ollama::{self, ChatMessage, ChatRequest, OllamaModel, StreamEvent, ToolCall};
use crate::persona::{self, AgentPreset};
use crate::secret;
use crate::skills::{self, SkillSummary};
use crate::tools;
use crate::whisper;
use crate::AppState;
use serde::Serialize;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::State;

static NEXT_APPROVAL: AtomicUsize = AtomicUsize::new(1);
const MAX_TOOL_ROUNDS: usize = 8;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppStatus {
    pub version: String,
    pub ollama_base: String,
    pub reachable: bool,
    pub skills_root: String,
    /// Há chave NVIDIA configurada (o valor nunca sai do backend).
    pub nvidia_configured: bool,
    /// A chave veio da variável de ambiente (prioridade sobre o cofre).
    pub nvidia_from_env: bool,
    pub nvidia_model: String,
    /// Pasta das notas do usuário (base de conhecimento local).
    pub knowledge_root: String,
    /// Pasta onde as ferramentas de código podem atuar.
    pub tools_root: String,
}

fn nvidia_key_now(state: &AppState) -> Option<String> {
    state.nvidia_key.lock().expect("mutex da chave NVIDIA").clone()
}

#[tauri::command]
pub async fn app_status(state: State<'_, AppState>) -> Result<AppStatus, String> {
    Ok(AppStatus {
        version: env!("CARGO_PKG_VERSION").to_string(),
        ollama_base: state.ollama_base.clone(),
        reachable: ollama::is_reachable(&state.http, &state.ollama_base).await,
        skills_root: state.skills_root.to_string_lossy().to_string(),
        nvidia_configured: nvidia_key_now(&state).is_some(),
        nvidia_from_env: crate::resolve_nvidia_key().is_some(),
        nvidia_model: nvidia::NEMOTRON_MODEL.to_string(),
        knowledge_root: state.knowledge_root.display().to_string(),
        tools_root: state.project_root.display().to_string(),
    })
}

#[tauri::command]
pub async fn list_models(state: State<'_, AppState>) -> Result<Vec<OllamaModel>, String> {
    // Ollama fora do ar não deve esconder o reforço em nuvem.
    let mut models = ollama::list_models(&state.http, &state.ollama_base)
        .await
        .unwrap_or_default();
    if nvidia_key_now(&state).is_some() {
        for (id, tamanho) in nvidia::NEMOTRON_MODELS {
            models.push(OllamaModel {
                name: id.to_string(),
                size: 0,
                details: Some(ollama::ModelDetails {
                    family: Some("nvidia-nim (nuvem)".to_string()),
                    parameter_size: Some(tamanho.to_string()),
                    quantization_level: None,
                }),
            });
        }
    }
    Ok(models)
}

#[tauri::command]
pub fn list_agents() -> Vec<AgentPreset> {
    persona::presets()
}

#[tauri::command]
pub fn list_tools_globais(state: State<'_, AppState>) -> Vec<SkillSummary> {
    skills::load_all(&state.skills_root)
}

/// Executa uma chamada de ferramenta, pedindo aprovação ao usuário quando a
/// ferramenta escreve arquivo ou roda comando. Devolve o texto que volta ao
/// modelo como resultado (JSON de erro quando algo falha ou é recusado).
async fn executar_ferramenta(
    state: &AppState,
    call: &ToolCall,
    on_event: &Channel<StreamEvent>,
) -> String {
    if tools::requires_approval(&call.name) {
        let id = format!(
            "aprovacao-{}-{}",
            std::process::id(),
            NEXT_APPROVAL.fetch_add(1, Ordering::Relaxed)
        );
        let (tx, rx) = std::sync::mpsc::channel::<bool>();
        state
            .approvals
            .lock()
            .expect("mutex de aprovacoes")
            .insert(id.clone(), tx);
        let _ = on_event.send(StreamEvent::Approval {
            id: id.clone(),
            tool: call.name.clone(),
            summary: tools::summarize(call),
        });
        let approved = match tauri::async_runtime::spawn_blocking(move || {
            rx.recv_timeout(Duration::from_secs(600)).unwrap_or(false)
        })
        .await
        {
            Ok(value) => value,
            Err(_) => false,
        };
        state.approvals.lock().expect("mutex de aprovacoes").remove(&id);
        if !approved {
            return serde_json::json!({
                "erro": "O usuário recusou esta ferramenta. Explique o que pretendia fazer e prossiga sem insistir."
            })
            .to_string();
        }
    }

    let root = state.project_root.clone();
    let name = call.name.clone();
    let args = call.arguments.clone();
    match tauri::async_runtime::spawn_blocking(move || tools::execute(&root, &name, &args)).await {
        Ok(Ok(text)) => text,
        Ok(Err(error)) => serde_json::json!({"erro": error}).to_string(),
        Err(error) => serde_json::json!({"erro": format!("falha ao executar a ferramenta: {error}")}).to_string(),
    }
}

#[tauri::command]
pub async fn chat_stream(
    state: State<'_, AppState>,
    request: ChatRequest,
    on_event: Channel<StreamEvent>,
) -> Result<(), String> {
    state.cancel.store(false, Ordering::Relaxed);

    // Alimenta o modelo com as skills `always: true`: o corpo delas entra no
    // system prompt como conhecimento local, com prioridade sobre a memória
    // genérica do modelo. Teto total para caber com folga no contexto (4096).
    let bodies = skills::load_always_bodies(&state.skills_root, 8_000);
    let mut request = request;
    if !bodies.is_empty() {
        let conhecimento = bodies
            .iter()
            .map(|s| format!("## {}\n{}", s.name, s.body))
            .collect::<Vec<_>>()
            .join("\n\n");
        let bloco = format!(
            "\n\n## Conhecimento fornecido localmente\n\
             Use o material abaixo como fonte primária. Se a resposta não estiver \
             nele nem no contexto da conversa, diga isso em vez de inventar.\n\n{conhecimento}"
        );
        request.system = Some(match request.system {
            Some(atual) if !atual.trim().is_empty() => format!("{atual}{bloco}"),
            _ => bloco.trim_start().to_string(),
        });
    }

    // Alimenta com a base de conhecimento do usuário: busca os trechos das
    // notas mais relevantes para a última pergunta e injeta só esses trechos
    // (vale para Ollama e Nemotron). Sem termo em comum, nada entra.
    let ultima_pergunta = request
        .messages
        .iter()
        .rev()
        .find(|m| m.role == "user")
        .map(|m| m.content.clone())
        .unwrap_or_default();
    if let Some(bloco) = knowledge::context_for(&state.knowledge_root, &ultima_pergunta, 3_000) {
        let bloco = format!("\n\n{bloco}");
        request.system = Some(match request.system {
            Some(atual) if !atual.trim().is_empty() => format!("{atual}{bloco}"),
            _ => bloco.trim_start().to_string(),
        });
    }

    let tools_defs = if request.tools_enabled {
        let nota = "\n\nFerramentas ligadas: você pode listar, ler e buscar arquivos do \
            projeto e, com aprovação do usuário, editar, escrever e rodar comandos. \
            Leia antes de editar; prefira editar_arquivo a reescrever arquivos inteiros; \
            se o usuário recusar uma ferramenta, explique e prossiga sem insistir.";
        request.system = Some(match request.system {
            Some(atual) if !atual.trim().is_empty() => format!("{atual}{nota}"),
            _ => nota.trim_start().to_string(),
        });
        Some(tools::definitions())
    } else {
        None
    };

    let mut working = request.messages.clone();

    for round in 0..MAX_TOOL_ROUNDS {
        let round_request = ChatRequest {
            model: request.model.clone(),
            messages: working.clone(),
            system: request.system.clone(),
            temperature: request.temperature,
            think_enabled: request.think_enabled,
            tools_enabled: request.tools_enabled,
        };

        let outcome = if nvidia::is_nvidia_model(&round_request.model) {
            let Some(key) = nvidia_key_now(&state) else {
                return Err(
                    "Modelo de nuvem selecionado, mas a chave NVIDIA não está configurada. \
                     Cole a chave em Ajustes → Reforço em nuvem (NVIDIA NIM)."
                        .to_string(),
                );
            };
            nvidia::chat(
                &state.http,
                &state.nvidia_base,
                &key,
                &round_request,
                tools_defs.clone(),
                state.cancel.as_ref(),
                |event| {
                    let _ = on_event.send(event);
                },
            )
            .await?
        } else {
            ollama::chat(
                &state.http,
                &state.ollama_base,
                round_request,
                tools_defs.clone(),
                state.cancel.as_ref(),
                |event| {
                    let _ = on_event.send(event);
                },
            )
            .await?
        };

        if !request.tools_enabled || outcome.tool_calls.is_empty() {
            break;
        }

        working.push(ChatMessage {
            role: "assistant".into(),
            content: outcome.text.clone(),
            thinking: None,
            tool_calls: Some(outcome.tool_calls.clone()),
            tool_name: None,
            tool_call_id: None,
        });

        for call in &outcome.tool_calls {
            let result = executar_ferramenta(&state, call, &on_event).await;
            working.push(ChatMessage {
                role: "tool".into(),
                content: result,
                thinking: None,
                tool_calls: None,
                tool_name: Some(call.name.clone()),
                tool_call_id: Some(call.id.clone()),
            });
        }

        if round + 1 >= MAX_TOOL_ROUNDS {
            let _ = on_event.send(StreamEvent::Token {
                text: "\n\nLimite de rodadas de ferramentas atingido — parei por segurança. Confira o que mudou e continue a conversa.".to_string(),
                thinking: false,
            });
            break;
        }
    }

    Ok(())
}

#[tauri::command]
pub fn cancel_generation(state: State<'_, AppState>) {
    state.cancel.store(true, Ordering::Relaxed);
}

/// --- Chave NVIDIA (cofre DPAPI) -------------------------------------------
/// A chave viaja da UI só para cá, é conferida ao vivo na NIM e gravada
/// protegida pelo DPAPI do usuário atual. Nunca volta para a interface.

#[tauri::command]
pub async fn set_nvidia_key(state: State<'_, AppState>, key: String) -> Result<bool, String> {
    let key = key.trim().to_string();
    if key.is_empty() {
        return Err("Cole a chave da NVIDIA primeiro (começa com nvapi-). Pegue em build.nvidia.com.".to_string());
    }
    if key.len() < 20 {
        return Err("Essa chave parece curta demais para uma chave NVIDIA — confira se colou inteira.".to_string());
    }

    let url = format!("{}/models", state.nvidia_base.trim_end_matches('/'));
    let response = state
        .http
        .get(&url)
        .header("Authorization", format!("Bearer {key}"))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("não consegui falar com a NVIDIA para conferir a chave: {e}"))?;
    if !response.status().is_success() {
        let status = response.status();
        let detalhe = response.text().await.unwrap_or_default();
        let detalhe: String = detalhe.chars().take(300).collect();
        return Err(format!(
            "A NVIDIA recusou a chave ({status}). Confira se colou a chave certa: {detalhe}"
        ));
    }

    secret::save_key(&state.data_dir, &key)?;
    // Ambiente continua tendo prioridade enquanto existir.
    let vigente = crate::resolve_nvidia_key().or(Some(key));
    *state.nvidia_key.lock().expect("mutex da chave NVIDIA") = vigente;
    Ok(true)
}

#[tauri::command]
pub fn clear_nvidia_key(state: State<'_, AppState>) -> Result<bool, String> {
    secret::remove_key(&state.data_dir)?;
    *state.nvidia_key.lock().expect("mutex da chave NVIDIA") = crate::resolve_nvidia_key();
    Ok(true)
}

/// --- Base de conhecimento (notas do usuário) -------------------------------

#[tauri::command]
pub fn list_knowledge_notes(state: State<'_, AppState>) -> Vec<KnowledgeNote> {
    knowledge::list_notes(&state.knowledge_root)
}

#[tauri::command]
pub fn add_knowledge_note(
    state: State<'_, AppState>,
    titulo: String,
    conteudo: String,
) -> Result<KnowledgeNote, String> {
    knowledge::add_note(&state.knowledge_root, &titulo, &conteudo)
}

#[tauri::command]
pub fn import_knowledge_note(
    state: State<'_, AppState>,
    nome: String,
    conteudo: String,
) -> Result<KnowledgeNote, String> {
    knowledge::import_note(&state.knowledge_root, &nome, &conteudo)
}

#[tauri::command]
pub fn delete_knowledge_note(state: State<'_, AppState>, arquivo: String) -> Result<(), String> {
    knowledge::remove_note(&state.knowledge_root, &arquivo)
}

#[tauri::command]
pub fn open_knowledge_folder(state: State<'_, AppState>) -> Result<String, String> {
    knowledge::open_folder(&state.knowledge_root)
}

/// --- Whisper local (STT) ----------------------------------------------------

#[tauri::command]
pub fn whisper_status(state: State<'_, AppState>) -> whisper::WhisperStatus {
    whisper::status(&state.whisper_root)
}

#[tauri::command]
pub async fn download_whisper_engine(
    state: State<'_, AppState>,
    on_event: Channel<f64>,
) -> Result<(), String> {
    let client = state.http.clone();
    let root = state.whisper_root.clone();
    let canal = on_event.clone();
    whisper::download_engine(&client, &root, move |progresso| {
        let _ = canal.send(progresso);
    })
    .await
}

#[tauri::command]
pub async fn download_whisper_model(
    state: State<'_, AppState>,
    modelo: String,
    on_event: Channel<f64>,
) -> Result<(), String> {
    let client = state.http.clone();
    let root = state.whisper_root.clone();
    let canal = on_event.clone();
    whisper::download_model(&client, &root, &modelo, move |progresso| {
        let _ = canal.send(progresso);
    })
    .await
}

#[tauri::command]
pub async fn transcribe_audio(
    state: State<'_, AppState>,
    audio_base64: String,
    idioma: String,
    modelo: String,
) -> Result<String, String> {
    let root = state.whisper_root.clone();
    tauri::async_runtime::spawn_blocking(move || {
        whisper::transcribe_sync(&root, &modelo, &idioma, &audio_base64)
    })
    .await
    .map_err(|e| format!("falha ao transcrever o áudio: {e}"))?
}

/// Responde a um pedido de aprovação de ferramenta vindo da UI.
#[tauri::command]
pub fn respond_tool_approval(state: State<'_, AppState>, id: String, approved: bool) -> bool {
    let sender = state.approvals.lock().expect("mutex de aprovacoes").remove(&id);
    match sender {
        Some(tx) => tx.send(approved).is_ok(),
        None => false,
    }
}
