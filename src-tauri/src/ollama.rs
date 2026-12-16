use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelDetails {
    #[serde(default)]
    pub family: Option<String>,
    #[serde(default)]
    pub parameter_size: Option<String>,
    #[serde(default)]
    pub quantization_level: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OllamaModel {
    pub name: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub details: Option<ModelDetails>,
}

#[derive(Debug, Deserialize)]
struct TagsResponse {
    #[serde(default)]
    models: Vec<OllamaModel>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    #[serde(default)]
    pub content: String,
    /// Modelos de raciocínio (deepseek-r1, qwen3) transmitem o "pensamento"
    /// neste campo: `content` fica vazio até o raciocínio terminar.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ChatRequest {
    pub model: String,
    #[serde(default)]
    pub messages: Vec<ChatMessage>,
    #[serde(default)]
    pub system: Option<String>,
    #[serde(default)]
    pub temperature: Option<f32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum StreamEvent {
    Start { model: String },
    Token { text: String, thinking: bool },
    Done { total_tokens: Option<u32>, elapsed_ms: u64 },
}

#[derive(Debug, Deserialize)]
struct Chunk {
    #[serde(default)]
    message: Option<ChatMessage>,
    #[serde(default)]
    done: bool,
    #[serde(default)]
    eval_count: Option<u32>,
}

fn endpoint(base: &str, path: &str) -> String {
    format!("{}/{}", base.trim_end_matches('/'), path.trim_start_matches('/'))
}

/// Traduz um `message` do Ollama em saídas de stream: primeiro o raciocínio,
/// depois a resposta. Modelos sem raciocínio só produzem `content`.
fn tokens_of(message: ChatMessage) -> Vec<(String, bool)> {
    let mut tokens = Vec::new();

    if let Some(thinking) = message.thinking.filter(|text| !text.is_empty()) {
        tokens.push((thinking, true));
    }

    if !message.content.is_empty() {
        tokens.push((message.content, false));
    }

    tokens
}

pub async fn is_reachable(client: &reqwest::Client, base: &str) -> bool {
    matches!(
        client
            .get(endpoint(base, "api/version"))
            .timeout(std::time::Duration::from_secs(2))
            .send()
            .await,
        Ok(res) if res.status().is_success()
    )
}

pub async fn list_models(client: &reqwest::Client, base: &str) -> Result<Vec<OllamaModel>, String> {
    let res = client
        .get(endpoint(base, "api/tags"))
        .timeout(std::time::Duration::from_secs(8))
        .send()
        .await
        .map_err(|error| format!("Ollama inacessível: {error}"))?;

    if !res.status().is_success() {
        return Err(format!("Ollama respondeu {}", res.status()));
    }

    let tags: TagsResponse = res.json().await.map_err(|error| error.to_string())?;
    Ok(tags.models)
}

/// Envia a conversa e devolve os tokens via callback, conforme chegam.
pub async fn chat<F>(
    client: &reqwest::Client,
    base: &str,
    request: ChatRequest,
    cancel: &AtomicBool,
    on_event: F,
) -> Result<(), String>
where
    F: Fn(StreamEvent),
{
    let started = Instant::now();
    on_event(StreamEvent::Start {
        model: request.model.clone(),
    });

    let mut messages: Vec<serde_json::Value> = Vec::with_capacity(request.messages.len() + 1);
    if let Some(system) = request.system.as_deref() {
        if !system.trim().is_empty() {
            messages.push(serde_json::json!({ "role": "system", "content": system }));
        }
    }
    for message in &request.messages {
        messages.push(serde_json::json!({
            "role": message.role,
            "content": message.content,
        }));
    }

    let body = serde_json::json!({
        "model": request.model,
        "messages": messages,
        "stream": true,
        "options": { "temperature": request.temperature.unwrap_or(0.7) },
    });

    let response = client
        .post(endpoint(base, "api/chat"))
        .json(&body)
        .send()
        .await
        .map_err(|error| format!("Ollama inacessível: {error}"))?;

    if !response.status().is_success() {
        let status = response.status();
        let detail = response.text().await.unwrap_or_default();
        return Err(format!("Ollama respondeu {status}: {detail}"));
    }

    let mut stream = response.bytes_stream();
    let mut buffer = String::new();

    while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::Relaxed) {
            on_event(StreamEvent::Done {
                total_tokens: None,
                elapsed_ms: started.elapsed().as_millis() as u64,
            });
            return Ok(());
        }

        let bytes = chunk.map_err(|error| error.to_string())?;
        buffer.push_str(&String::from_utf8_lossy(&bytes));

        while let Some(position) = buffer.find('\n') {
            let line = buffer[..position].trim().to_owned();
            buffer.drain(..=position);

            if line.is_empty() {
                continue;
            }

            let Ok(parsed) = serde_json::from_str::<Chunk>(&line) else {
                continue;
            };

            if let Some(message) = parsed.message {
                for (text, thinking) in tokens_of(message) {
                    on_event(StreamEvent::Token { text, thinking });
                }
            }

            if parsed.done {
                on_event(StreamEvent::Done {
                    total_tokens: parsed.eval_count,
                    elapsed_ms: started.elapsed().as_millis() as u64,
                });
                return Ok(());
            }
        }
    }

    on_event(StreamEvent::Done {
        total_tokens: None,
        elapsed_ms: started.elapsed().as_millis() as u64,
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mensagem(content: &str, thinking: Option<&str>) -> ChatMessage {
        ChatMessage {
            role: "assistant".into(),
            content: content.into(),
            thinking: thinking.map(str::to_owned),
        }
    }

    #[test]
    fn separa_raciocinio_da_resposta() {
        let tokens = tokens_of(mensagem("", Some("\nHmm")));
        assert_eq!(tokens, vec![("\nHmm".to_string(), true)]);
    }

    #[test]
    fn resposta_comum_nao_marca_raciocinio() {
        let tokens = tokens_of(mensagem("O céu é azul.", None));
        assert_eq!(tokens, vec![("O céu é azul.".to_string(), false)]);
    }

    #[test]
    fn descarta_campos_vazios() {
        assert!(tokens_of(mensagem("", Some(""))).is_empty());
        assert!(tokens_of(mensagem("", None)).is_empty());
    }

    #[test]
    fn corpus_do_deepseek_r1_chega_como_raciocinio() {
        let linha = r#"{"model":"deepseek-r1:8b","message":{"role":"assistant","content":"","thinking":"\nHmm"},"done":false}"#;
        let chunk: Chunk = serde_json::from_str(linha).expect("linha NDJSON válida");

        assert!(!chunk.done);
        assert_eq!(
            tokens_of(chunk.message.expect("message presente")),
            vec![("\nHmm".to_string(), true)]
        );
    }
}
