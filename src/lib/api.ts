import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  AgentPreset,
  AppStatus,
  ChatRequest,
  OllamaModel,
  ProviderConfig,
  SkillSummary,
  StreamEvent,
} from "./types";

/**
 * O ZAHREL roda dentro do Tauri (Rust). No navegador puro (npm run dev)
 * caímos num caminho de desenvolvimento que fala direto com o Ollama.
 */
export const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>);

const DEV_OLLAMA = "http://127.0.0.1:11434";

export async function appStatus(): Promise<AppStatus> {
  if (isTauri) {
    return invoke<AppStatus>("app_status");
  }

  const reachable = await pingOllama(DEV_OLLAMA);
  return {
    version: "0.1.0 (web)",
    ollamaBase: DEV_OLLAMA,
    reachable,
    skillsRoot: "skills/",
    nvidiaConfigured: false,
    nvidiaModel: "nvidia/nemotron-3.5-super-vl-120b-a12b",
    toolsRoot: "(somente no app desktop)",
  };
}

async function pingOllama(base: string): Promise<boolean> {
  try {
    const res = await fetch(`${base}/api/version`, { method: "GET" });
    return res.ok;
  } catch {
    return false;
  }
}

export async function listModels(): Promise<OllamaModel[]> {
  if (isTauri) {
    return invoke<OllamaModel[]>("list_models");
  }

  const res = await fetch(`${DEV_OLLAMA}/api/tags`);
  if (!res.ok) throw new Error(`Ollama respondeu ${res.status}`);
  const data = (await res.json()) as { models?: OllamaModel[] };
  return data.models ?? [];
}

export async function listAgents(): Promise<AgentPreset[]> {
  if (isTauri) {
    return invoke<AgentPreset[]>("list_agents");
  }
  return devAgents();
}

/** Responde a um pedido de aprovação de ferramenta (aprovar = true). */
export async function respondToolApproval(id: string, approved: boolean): Promise<boolean> {
  if (!isTauri) return false;
  return invoke<boolean>("respond_tool_approval", { id, approved });
}

/** Lista de tools (skills) disponíveis globalmente, lidas da pasta skills/ */
export async function listToolsGlobais(): Promise<SkillSummary[]> {
  if (isTauri) {
    return invoke<SkillSummary[]>("list_tools_globais");
  }
  return devToolsGlobais();
}

export async function chatStream(request: ChatRequest, onEvent: (event: StreamEvent) => void): Promise<void> {
  if (isTauri) {
    const channel = new Channel<StreamEvent>();
    channel.onmessage = onEvent;
    await invoke("chat_stream", { request, onEvent: channel });
    return;
  }

  await devChatStream(request, onEvent);
}

export async function cancelGeneration(): Promise<void> {
  if (isTauri) {
    await invoke("cancel_generation");
  }
}

/** Caminho de desenvolvimento: streaming NDJSON direto do Ollama via fetch. */
async function devChatStream(request: ChatRequest, onEvent: (event: StreamEvent) => void): Promise<void> {
  const startedAt = performance.now();
  onEvent({ type: "start", model: request.model });

  const messages = request.system
    ? [{ role: "system" as const, content: request.system }, ...request.messages]
    : request.messages;

  let res: Response;
  try {
    res = await fetch(`${DEV_OLLAMA}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: request.model,
        messages,
        stream: true,
        // Mesmo perfil de precisão do caminho Tauri (ver ollama.rs).
        keep_alive: "30m",
        ...(request.model.startsWith("qwen3") ? { think: request.thinkEnabled ?? false } : {}),
        options: {
          temperature: Math.min(request.temperature ?? 0.1, 0.3),
          num_ctx: 8192,
          top_p: 0.9,
          seed: 42,
        },
      }),
    });
  } catch (error) {
    onEvent({ type: "error", message: `Ollama inacessível: ${(error as Error).message}` });
    return;
  }

  if (!res.ok || !res.body) {
    const detail = await res.text().catch(() => "Erro desconhecido");
    onEvent({ type: "error", message: `Ollama respondeu ${res.status}. ${detail}` });
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let tokens = 0;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (!line) continue;

      try {
        const chunk = JSON.parse(line) as {
          message?: { content?: string; thinking?: string };
          done?: boolean;
          eval_count?: number;
        };
        if (chunk.message?.thinking) {
          onEvent({ type: "token", text: chunk.message.thinking, thinking: true });
        }
        const text = chunk.message?.content;
        if (text) {
          tokens += 1;
          onEvent({ type: "token", text });
        }
        if (chunk.done) {
          onEvent({
            type: "done",
            totalTokens: chunk.eval_count ?? tokens,
            elapsedMs: Math.round(performance.now() - startedAt),
          });
        }
      } catch {
        // linha parcial: ignora
      }
    }
  }
}

/** SpeechSynthesis do navegador para ler texto em voz alta */
export async function speakText(text: string, lang: string = "pt-BR"): Promise<void> {
  if (typeof window === "undefined") return;

  if ("speechSynthesis" in window) {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = lang;
    utterance.rate = 0.9;
    utterance.pitch = 1.0;
    utterance.volume = 1.0;

    // Tentar escolher voz em português se disponível
    const voices: SpeechSynthesisVoice[] = window.speechSynthesis.getVoices();
    const portugueseVoice = voices.find((v: SpeechSynthesisVoice) => v.lang.startsWith("pt"));
    if (portugueseVoice) {
      utterance.voice = portugueseVoice;
    }

    window.speechSynthesis.speak(utterance);
  }
}

/** Configurações padrão de provedores (API keys devem ser fornecidas pelo usuário) */
export const DEFAULT_PROVIDERS: ProviderConfig[] = [
  {
    id: "ollama-local",
    name: "Ollama Local",
    provider: "ollama",
    enabled: true,
    models: ["qwen3.5:9b", "llama2", "mistral"],
  },
  {
    id: "openai",
    name: "OpenAI",
    provider: "openai",
    enabled: false, // usuário deve inserir API key
    models: ["gpt-4o", "gpt-4", "gpt-3.5-turbo"],
  },
  {
    id: "anthropic",
    name: "Anthropic Claude",
    provider: "anthropic",
    enabled: false,
    models: ["claude-3-5-sonnet-20240620", "claude-3-opus-20240229"],
  },
  {
    id: "google",
    name: "Google Gemini",
    provider: "google",
    enabled: false,
    models: ["gemini-1.5-flash", "gemini-1.5-pro"],
  },
];

/** Lista todos os provedores configurados (Tauri + fallback web) */
export async function listProviders(): Promise<ProviderConfig[]> {
  if (isTauri) {
    return invoke<ProviderConfig[]>("list_providers");
  }
  return DEFAULT_PROVIDERS.filter((p) => p.enabled);
}

/** Define se um provedor está ativo ou não. Só funciona em modo Tauri. */
export async function setProviderEnabled(id: string, enabled: boolean): Promise<boolean> {
  if (!isTauri) return false;
  return invoke<boolean>("set_provider_enabled", { id, enabled });
}

/** Streaming de chat com provedor externo (OpenAI, Anthropic, Google) */
export async function chatStreamWithProvider(
  request: ChatRequest,
  onEvent: (event: StreamEvent) => void,
  provider: AIProvider,
  apiKey: string,
  baseURL?: string
): Promise<void> {
  const startedAt = performance.now();
  onEvent({ type: "start", model: request.model });

  const messages = request.system
    ? [{ role: "system" as const, content: request.system }, ...request.messages]
    : request.messages;

  let url: string;
  let headers: Record<string, string> = { "Content-Type": "application/json" };

  // Adiciona API key ao header se fornecida
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }

  switch (provider) {
    case "openai":
      url = baseURL || "https://api.openai.com/v1/chat/completions";
      break;
    case "anthropic":
      url = baseURL || "https://api.anthropic.com/v1/messages";
      headers["x-api-key"] = apiKey || "";
      headers["anthropic-version"] = "2023-06-01";
      break;
    case "google":
      url = baseURL || "https://generativelanguage.googleapis.com/v1beta/models:generateContent?key=" + (apiKey || "");
      headers["Content-Type"] = "application/json";
      break;
    default:
      // Fallback para Ollama
      url = `http://127.0.0.1:11434/api/chat`;
      break;
  }

  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: request.model,
        messages,
        stream: true,
      }),
    });

    if (!res.ok || !res.body) {
      const detail = await res.text().catch(() => "Erro desconhecido");
      onEvent({ type: "error", message: `${provider} respondeu ${res.status}. ${detail}` });
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let tokens = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (!line) continue;

        try {
          const chunk = JSON.parse(line);
          // Normalizar eventos para o formato interno do ZAHREL
          if (chunk.choices?.[0]?.delta?.content) {
            tokens += 1;
            onEvent({ type: "token", text: chunk.choices[0].delta.content });
          }
          if (chunk.choices?.[0]?.finish_reason) {
            onEvent({
              type: "done",
              totalTokens: tokens,
              elapsedMs: Math.round(performance.now() - startedAt),
            });
          }
          // Thinking para OpenAI/Anthropic
          if (chunk.choices?.[0]?.delta?.reasoning) {
            onEvent({ type: "token", text: chunk.choices[0].delta.reasoning, thinking: true });
          }
        } catch {
          // linha parcial: ignora
        }
      }
    }
  } catch (error) {
    onEvent({ type: "error", message: `${provider} inacessível: ${(error as Error).message}` });
  }
}

function devAgents(): AgentPreset[] {
  return [
    {
      id: "zahrel",
      name: "ZAHREL",
      description: "Assistente base, direto e honesto.",
      system: "Você é ZAHREL, um assistente técnico local. Responda em português do Brasil.",
      modulo: "standard",
      caminho: false,
      tools: [],
      habilidades: [],
    },
  ];
}

/** Configurações padrão de provedores (API keys devem ser fornecidas pelo usuário) */
export const DEFAULT_PROVIDERS: ProviderConfig[] = [
  {
    id: "ollama-local",
    name: "Ollama Local",
    provider: "ollama",
    enabled: true,
    models: ["qwen3.5:9b", "llama2", "mistral"],
  },
  {
    id: "openai",
    name: "OpenAI",
    provider: "openai",
    enabled: false, // usuário deve inserir API key
    models: ["gpt-4o", "gpt-4", "gpt-3.5-turbo"],
  },
  {
    id: "anthropic",
    name: "Anthropic Claude",
    provider: "anthropic",
    enabled: false,
    models: ["claude-3-5-sonnet-20240620", "claude-3-opus-20240229"],
  },
  {
    id: "google",
    name: "Google Gemini",
    provider: "google",
    enabled: false,
    models: ["gemini-1.5-flash", "gemini-1.5-pro"],
  },
];