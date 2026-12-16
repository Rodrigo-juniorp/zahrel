import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  AgentPreset,
  AppStatus,
  ChatRequest,
  OllamaModel,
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
    const detail = await res.text().catch(() => "");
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

function devToolsGlobais(): SkillSummary[] {
  try {
    const raw = localStorage.getItem("zahrel.skills.v1");
    if (!raw) return [];
    return JSON.parse(raw);
  } catch {
    return [];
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