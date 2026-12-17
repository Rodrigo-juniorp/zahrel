//! Reforço em nuvem: NVIDIA NIM (OpenAI-compatível).
//!
//! O modelo padrão é o mesmo que já está configurado no Epaminondas Hub
//! (`nvidia/nemotron-3.5-super-vl-120b-a12b`). A chave vem da variável de
//! ambiente `NVIDIA_API_KEY` (ou `ZAHREL_NVIDIA_API_KEY`) ou do cofre DPAPI
//! do app (ver `secret.rs`) e nunca é devolvida ao frontend — a UI só sabe
//! se está configurada ou não.

use crate::ollama::{precision_temperature, ChatOutcome, ChatRequest, StreamEvent, ToolCall};
use futures_util::StreamExt;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

pub const NEMOTRON_MODEL: &str = "nvidia/nemotron-3.5-super-vl-120b-a12b";
pub const DEFAULT_BASE: &str = "https://integrate.api.nvidia.com/v1";

/// Nemotron verificados no catálogo da NIM (responderam 200 num chat real).
/// (id, tamanho aproximado para exibir no seletor)
pub const NEMOTRON_MODELS: &[(&str, &str)] = &[
    ("nvidia/nemotron-3.5-super-vl-120b-a12b", "120B"),
    ("nvidia/nemotron-3.5-lightning-30b-a3b", "30B"),
    ("nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", "30B"),
    ("nvidia/nemotron-3-ultra-550b-a55b", "550B"),
    ("nvidia/nemotron-3.5-bolt-e4b", "4B"),
];

/// Qualquer modelo `nvidia/...` vai para a NIM; o resto vai para o Ollama.
pub fn is_nvidia_model(model: &str) -> bool {
    model.starts_with("nvidia/")
}

#[derive(Debug, Default)]
struct Frag {
    id: String,
    name: String,
    args: String,
}

/// Converte as mensagens internas para o formato de mensagens da OpenAI/NIM.
fn to_openai_messages(request: &ChatRequest) -> Vec<serde_json::Value> {
    let mut messages = Vec::new();
    if let Some(system) = &request.system {
        if !system.trim().is_empty() {
            messages.push(serde_json::json!({"role": "system", "content": system}));
        }
    }
    for message in &request.messages {
        let mut value = serde_json::json!({"role": message.role, "content": message.content});
        if let Some(calls) = &message.tool_calls {
            value["tool_calls"] = serde_json::json!(
                calls
                    .iter()
                    .map(|c| serde_json::json!({
                        "id": c.id,
                        "type": "function",
                        "function": {"name": c.name, "arguments": c.arguments},
                    }))
                    .collect::<Vec<_>>()
            );
        }
        if message.role == "tool" {
            if let Some(id) = &message.tool_call_id {
                value["tool_call_id"] = serde_json::json!(id);
            }
            if let Some(name) = &message.tool_name {
                value["tool_name"] = serde_json::json!(name);
            }
        }
        messages.push(value);
    }
    messages
}

/// Acumula fragmentos de tool_calls de um delta SSE (id/nome chegam uma vez,
/// os argumentos chegam em pedaços).
fn ingest_delta(delta: &serde_json::Value, frags: &mut BTreeMap<usize, Frag>) {
    let Some(calls) = delta.get("tool_calls").and_then(|v| v.as_array()) else {
        return;
    };
    for (pos, call) in calls.iter().enumerate() {
        let index = call.get("index").and_then(|v| v.as_u64()).unwrap_or(pos as u64) as usize;
        let frag = frags.entry(index).or_default();
        if let Some(id) = call.get("id").and_then(|v| v.as_str()) {
            if frag.id.is_empty() {
                frag.id = id.to_string();
            }
        }
        if let Some(function) = call.get("function") {
            if let Some(name) = function.get("name").and_then(|v| v.as_str()) {
                if frag.name.is_empty() {
                    frag.name = name.to_string();
                }
            }
            if let Some(args) = function.get("arguments").and_then(|v| v.as_str()) {
                frag.args.push_str(args);
            }
        }
    }
}

fn frags_to_calls(frags: BTreeMap<usize, Frag>) -> Vec<ToolCall> {
    frags
        .into_values()
        .filter(|f| !f.name.is_empty())
        .map(|f| ToolCall {
            id: if f.id.is_empty() { format!("call_{}", f.name) } else { f.id },
            name: f.name,
            arguments: serde_json::from_str(&f.args).unwrap_or(serde_json::json!({})),
        })
        .collect()
}

/// Conversa com streaming SSE na NVIDIA NIM. Mesma assinatura de resultado
/// do caminho Ollama: texto emitido + chamadas de ferramenta da rodada.
pub async fn chat<F>(
    client: &reqwest::Client,
    base: &str,
    key: &str,
    request: &ChatRequest,
    tools: Option<serde_json::Value>,
    cancel: &AtomicBool,
    on_event: F,
) -> Result<ChatOutcome, String>
where
    F: Fn(StreamEvent),
{
    let started = Instant::now();
    on_event(StreamEvent::Start {
        model: request.model.clone(),
    });

    let mut body = serde_json::json!({
        "model": request.model,
        "messages": to_openai_messages(request),
        "stream": true,
        "temperature": precision_temperature(request.temperature),
        "top_p": 0.9,
        "max_tokens": 4096,
    });
    if let Some(tools) = tools {
        body["tools"] = tools;
        body["tool_choice"] = serde_json::json!("auto");
    }

    let url = format!("{}/chat/completions", base.trim_end_matches('/'));
    let response = client
        .post(&url)
        .header("Authorization", format!("Bearer {key}"))
        .json(&body)
        .send()
        .await
        .map_err(|error| format!("NVIDIA NIM inacessível: {error}"))?;

    if !response.status().is_success() {
        let status = response.status();
        let detail = response.text().await.unwrap_or_default();
        let detail: String = detail.chars().take(600).collect();
        return Err(format!(
            "NVIDIA NIM respondeu {status}: {detail} (confira a chave em Ajustes → Reforço em nuvem e o modelo {NEMOTRON_MODEL})"
        ));
    }

    let mut stream = response.bytes_stream();
    let mut buffer = String::new();
    let mut answer_text = String::new();
    let mut frags: BTreeMap<usize, Frag> = BTreeMap::new();
    let mut finished = false;

    'outer: while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::Relaxed) {
            break 'outer;
        }
        let bytes = chunk.map_err(|error| error.to_string())?;
        buffer.push_str(&String::from_utf8_lossy(&bytes));

        while let Some(position) = buffer.find('\n') {
            let line = buffer[..position].trim().to_owned();
            buffer.drain(..=position);
            let Some(data) = line.strip_prefix("data:") else { continue };
            let data = data.trim();
            if data == "[DONE]" {
                finished = true;
                break 'outer;
            }
            let Ok(json) = serde_json::from_str::<serde_json::Value>(data) else { continue };
            let Some(choice) = json.get("choices").and_then(|c| c.as_array()).and_then(|a| a.first()) else {
                continue;
            };
            let Some(delta) = choice.get("delta") else { continue };

            if let Some(thinking) = delta.get("reasoning_content").and_then(|v| v.as_str()) {
                if !thinking.is_empty() {
                    on_event(StreamEvent::Token { text: thinking.to_string(), thinking: true });
                }
            }
            if let Some(text) = delta.get("content").and_then(|v| v.as_str()) {
                if !text.is_empty() {
                    answer_text.push_str(text);
                    on_event(StreamEvent::Token { text: text.to_string(), thinking: false });
                }
            }
            ingest_delta(delta, &mut frags);
            if choice.get("finish_reason").is_some_and(|v| !v.is_null()) {
                finished = true;
            }
        }
    }

    on_event(StreamEvent::Done {
        total_tokens: None,
        elapsed_ms: started.elapsed().as_millis() as u64,
    });
    let _ = finished;
    Ok(ChatOutcome { text: answer_text, tool_calls: frags_to_calls(frags) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn msg(role: &str, content: &str) -> crate::ollama::ChatMessage {
        crate::ollama::ChatMessage {
            role: role.into(),
            content: content.into(),
            thinking: None,
            tool_calls: None,
            tool_name: None,
            tool_call_id: None,
        }
    }

    #[test]
    fn converte_system_tool_e_tool_calls() {
        let mut assistant = msg("assistant", "");
        assistant.tool_calls = Some(vec![ToolCall {
            id: "call_1".into(),
            name: "ler_arquivo".into(),
            arguments: json!({"caminho": "src/lib.rs"}),
        }]);
        let mut tool = msg("tool", "{\"ok\":true}");
        tool.tool_name = Some("ler_arquivo".into());
        tool.tool_call_id = Some("call_1".into());

        let request = ChatRequest {
            model: NEMOTRON_MODEL.into(),
            messages: vec![msg("user", "leia o lib.rs"), assistant, tool],
            system: Some("Seja preciso.".into()),
            temperature: Some(0.1),
            think_enabled: None,
            tools_enabled: true,
        };
        let out = to_openai_messages(&request);
        assert_eq!(out.len(), 4);
        assert_eq!(out[0]["role"], "system");
        assert_eq!(out[2]["tool_calls"][0]["function"]["name"], "ler_arquivo");
        assert_eq!(out[3]["role"], "tool");
        assert_eq!(out[3]["tool_call_id"], "call_1");
    }

    #[test]
    fn acumula_argumentos_em_fragmentos() {
        let mut frags = BTreeMap::new();
        ingest_delta(
            &json!({"tool_calls": [{"index": 0, "id": "c1", "function": {"name": "ler_arquivo", "arguments": "{\"caminho\":"}}]}),
            &mut frags,
        );
        ingest_delta(
            &json!({"tool_calls": [{"index": 0, "function": {"arguments": "\"src/lib.rs\"}"}}]}),
            &mut frags,
        );
        let calls = frags_to_calls(frags);
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].name, "ler_arquivo");
        assert_eq!(calls[0].id, "c1");
        assert_eq!(calls[0].arguments, json!({"caminho": "src/lib.rs"}));
    }
}
