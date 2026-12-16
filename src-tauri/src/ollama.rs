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

/// Chamada de ferramenta devolvida pelo modelo (Ollama ou NVIDIA).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub arguments: serde_json::Value,
}

#[derive(Debug, Deserialize)]
struct RawToolCall {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    function: Option<RawToolFunction>,
}

#[derive(Debug, Deserialize)]
struct RawToolFunction {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    arguments: Option<serde_json::Value>,
}

fn raw_to_tool_call(raw: RawToolCall, index: usize) -> Option<ToolCall> {
    let function = raw.function?;
    let name = function.name?;
    let arguments = match function.arguments {
        Some(serde_json::Value::String(s)) => serde_json::from_str(&s).unwrap_or(serde_json::json!({})),
        Some(value) => value,
        None => serde_json::json!({}),
    };
    Some(ToolCall {
        id: raw.id.filter(|s| !s.is_empty()).unwrap_or_else(|| format!("call_{index}")),
        name,
        arguments,
    })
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
    /// Chamadas de ferramenta feitas pelo assistente nesta mensagem.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Vec<ToolCall>>,
    /// Ferramenta que gerou esta mensagem (role "tool").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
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
    /// Usuário ligou o raciocínio (think) para esta conversa. Só afeta
    /// modelos qwen3; ausente = desligado (padrão rápido).
    #[serde(default)]
    pub think_enabled: Option<bool>,
    /// O usuário ligou as ferramentas de código para esta conversa.
    #[serde(default)]
    pub tools_enabled: bool,
}

/// Resultado de uma rodada de conversa: texto emitido e chamadas de
/// ferramenta pedidas pelo modelo (vazio quando ele só respondeu).
#[derive(Debug, Clone)]
pub struct ChatOutcome {
    pub text: String,
    pub tool_calls: Vec<ToolCall>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum StreamEvent {
    Start { model: String },
    Token { text: String, thinking: bool },
    /// Uma ferramenta de escrita/comando aguarda aprovação do usuário.
    Approval { id: String, tool: String, summary: String },
    Done { total_tokens: Option<u32>, elapsed_ms: u64 },
}

#[derive(Debug, Deserialize)]
struct Chunk {
    #[serde(default)]
    message: Option<ChatMessage>,
    #[serde(default)]
    tool_calls: Option<Vec<RawToolCall>>,
    #[serde(default)]
    done: bool,
    #[serde(default)]
    eval_count: Option<u32>,
}

fn endpoint(base: &str, path: &str) -> String {
    format!("{}/{}", base.trim_end_matches('/'), path.trim_start_matches('/'))
}

/// Temperatura efetiva do perfil de precisão: padrão 0,1, teto 0,3.
pub fn precision_temperature(temperature: Option<f32>) -> f32 {
    temperature.unwrap_or(0.1).clamp(0.0, 0.3)
}

/// Perfil de precisão do ZAHREL: troca velocidade por rigor.
/// Temperatura baixa (teto 0,3 mesmo se a UI pedir mais), contexto de 4096
/// tokens (carga leve na VRAM e o conhecimento injetado cabe com folga),
/// top_p contido e seed fixa para respostas reproduzíveis.
fn chat_options(temperature: Option<f32>) -> serde_json::Value {
    serde_json::json!({
        "temperature": precision_temperature(temperature),
        "num_ctx": 4096,
        "top_p": 0.9,
        "seed": 42,
    })
}

/// Parâmetro `think` para modelos híbridos qwen3: desligado por padrão
/// (responde direto — ligado, o Qwen gastou 2265 tokens "pensando" numa
/// multiplicação simples) e ligado quando o usuário pede raciocínio.
/// Outros modelos não recebem o campo (deepseek-r1 ignora de qualquer forma).
fn think_value(model: &str, enabled: Option<bool>) -> Option<serde_json::Value> {
    if model.starts_with("qwen3") {
        Some(serde_json::json!(enabled.unwrap_or(false)))
    } else {
        None
    }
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
/// Retorna o texto final e as chamadas de ferramenta da rodada (se houver).
pub async fn chat<F>(
    client: &reqwest::Client,
    base: &str,
    request: ChatRequest,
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

    let mut messages: Vec<serde_json::Value> = Vec::with_capacity(request.messages.len() + 1);
    if let Some(system) = request.system.as_deref() {
        if !system.trim().is_empty() {
            messages.push(serde_json::json!({ "role": "system", "content": system }));
        }
    }
    for message in &request.messages {
        let mut value = serde_json::json!({
            "role": message.role,
            "content": message.content,
        });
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
            if let Some(name) = &message.tool_name {
                value["tool_name"] = serde_json::json!(name);
            }
        }
        messages.push(value);
    }

    let mut body = serde_json::json!({
        "model": request.model,
        "messages": messages,
        "stream": true,
        // Mantém o modelo carregado entre conversas: sem recarregar do disco
        // a cada pergunta (e sem estourar timeout de primeira carga).
        "keep_alive": "30m",
        "options": chat_options(request.temperature),
    });
    if let Some(tools) = tools {
        body["tools"] = tools;
    }
    if let Some(think) = think_value(&request.model, request.think_enabled) {
        body["think"] = think;
    }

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
    let mut answer_text = String::new();
    let mut tool_calls: Vec<ToolCall> = Vec::new();

    while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::Relaxed) {
            on_event(StreamEvent::Done {
                total_tokens: None,
                elapsed_ms: started.elapsed().as_millis() as u64,
            });
            return Ok(ChatOutcome { text: answer_text, tool_calls });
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
            let Chunk { message, tool_calls: raw_calls, done, eval_count } = parsed;

            if let Some(message) = message {
                if let Some(calls) = message.tool_calls.clone() {
                    tool_calls.extend(calls);
                }
                for (text, thinking) in tokens_of(message) {
                    if !thinking {
                        answer_text.push_str(&text);
                    }
                    on_event(StreamEvent::Token { text, thinking });
                }
            }

            if let Some(raw_calls) = raw_calls {
                for raw in raw_calls {
                    let index = tool_calls.len();
                    if let Some(call) = raw_to_tool_call(raw, index) {
                        tool_calls.push(call);
                    }
                }
            }

            if done {
                on_event(StreamEvent::Done {
                    total_tokens: eval_count,
                    elapsed_ms: started.elapsed().as_millis() as u64,
                });
                return Ok(ChatOutcome { text: answer_text, tool_calls });
            }
        }
    }

    on_event(StreamEvent::Done {
        total_tokens: None,
        elapsed_ms: started.elapsed().as_millis() as u64,
    });
    Ok(ChatOutcome { text: answer_text, tool_calls })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mensagem(content: &str, thinking: Option<&str>) -> ChatMessage {
        ChatMessage {
            role: "assistant".into(),
            content: content.into(),
            thinking: thinking.map(str::to_owned),
            tool_calls: None,
            tool_name: None,
            tool_call_id: None,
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
    fn perfil_de_precisao_limitada_e_contexto_amplo() {
        // f32 -> JSON não é exato (0.1 vira 0.10000000149...), então compara com tolerância.
        let temp = |v: &serde_json::Value| v["temperature"].as_f64().expect("temperature numérica");

        let padrao = chat_options(None);
        assert!((temp(&padrao) - 0.1).abs() < 1e-6);
        assert_eq!(padrao["num_ctx"], serde_json::json!(4096));
        assert_eq!(padrao["seed"], serde_json::json!(42));

        // Pedido criativo da UI é contido pelo teto do perfil de precisão.
        assert!((temp(&chat_options(Some(0.7))) - 0.3).abs() < 1e-6);
        assert!((temp(&chat_options(Some(0.1))) - 0.1).abs() < 1e-6);
    }

    #[test]
    fn think_so_para_qwen3_e_desligado_por_padrao() {
        assert_eq!(think_value("qwen3.5:9b", None), Some(serde_json::json!(false)));
        assert_eq!(think_value("qwen3:8b", Some(true)), Some(serde_json::json!(true)));
        assert_eq!(think_value("deepseek-r1:8b", Some(true)), None);
        assert_eq!(think_value("gemma3:4b", None), None);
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
