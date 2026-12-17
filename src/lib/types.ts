export type Role = "user" | "assistant" | "system";

export type AgentMode = "standard" | "tool-use" | "research" | "code" | "conselho";

export interface ChatMessage {
  role: Role;
  content: string;
  /** Raciocínio transmitido por modelos como deepseek-r1 e qwen3. */
  thinking?: string;
  toolName?: string;
  toolCallId?: string;
}

export type AIProvider = "ollama" | "openai" | "anthropic" | "google";

export interface ProviderConfig {
  id: string;
  name: string;
  provider: AIProvider;
  apiKey?: string; // sem salvamento persistente por segurança default
  baseURL?: string;
  models: string[]; // modelos disponíveis (podem ser carregados dinamicamente)
  enabled: boolean; // toggle na interface
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  system?: string;
  temperature?: number;
  /** Ligar o raciocínio (think) do modelo nesta conversa. Padrão: desligado. */
  thinkEnabled?: boolean;
  /** Usuário ligou as ferramentas de código para esta conversa. */
  toolsEnabled?: boolean;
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
  | { type: "approval"; id: string; tool: string; summary: string }
  | { type: "done"; totalTokens?: number; elapsedMs: number }
  | { type: "error"; message: string };

export interface AppStatus {
  version: string;
  ollamaBase: string;
  reachable: boolean;
  skillsRoot: string;
  nvidiaConfigured: boolean;
  /** Chave veio da variável de ambiente (prioridade sobre o cofre do app). */
  nvidiaFromEnv: boolean;
  nvidiaModel: string;
  knowledgeRoot: string;
  toolsRoot: string;
}

/** Uma nota da base de conhecimento local (arquivo .md/.txt do usuário). */
export interface KnowledgeNote {
  arquivo: string;
  titulo: string;
  caracteres: number;
  previa: string;
}

/** Motor Whisper local presente? (baixado sob demanda, fora do instalador) */
export interface WhisperStatus {
  instalado: boolean;
  /** Modelos já baixados: "base" | "small". */
  modelos: string[];
}

/** Motor de reconhecimento de voz escolhido em Ajustes. */
export type VoiceEngine = "navegador" | "whisper";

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
  modulo: string; // "standard" | "tool-use" | "research" | "code" | "conselho"
  caminho: boolean; // legado: Modo Caminho bíblico
  tools: string[]; // ids de skills/tools permitidas
  habilidades: string[]; // nomes de skills carregáveis
  provider: AIProvider; // provedor ativo para este agente
}

export interface SkillSummary {
  name: string;
  description: string;
  path: string;
  always?: boolean;
  categoria?: string;
}

/** Permissão de acesso ao microfone */
export type VoicePermission = "granted" | "denied" | "unknown";

/** Configuração de voz do usuário */
export interface VoiceConfig {
  enabled: boolean; // toggle na interface (Header/Settings)
  permission: VoicePermission; // estado atual do navegador
  continuous: boolean; // ouvir continuamente ou por frase/atalho
  language: string; // código de idioma (pt-BR, en-US, es-ES, etc.)
}
