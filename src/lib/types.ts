export type Role = "user" | "assistant" | "system";

export interface ChatMessage {
  role: Role;
  content: string;
  /** Raciocínio transmitido por modelos como deepseek-r1 e qwen3. */
  thinking?: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  system?: string;
  temperature?: number;
}

export interface OllamaModel {
  name: string;
  size?: number;
  details?: {
    family?: string;
    parameter_size?: string;
    quantization_level?: string;
  };
}

export type StreamEvent =
  | { type: "start"; model: string }
  | { type: "token"; text: string; thinking?: boolean }
  | { type: "done"; totalTokens?: number; elapsedMs: number }
  | { type: "error"; message: string };

export interface AppStatus {
  version: string;
  ollamaBase: string;
  reachable: boolean;
  skillsRoot: string;
}

export interface Session {
  id: string;
  title: string;
  model: string;
  agentId: string;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
}

export interface AgentPreset {
  id: string;
  name: string;
  description: string;
  system: string;
  caminho: boolean;
}

export interface SkillSummary {
  name: string;
  description: string;
  path: string;
}
