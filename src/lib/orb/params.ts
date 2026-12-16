/**
 * Estados do orbe neural do ZAHREL.
 *
 * O orbe mistura dez estados. Cada estado é uma linha de 16 números e o
 * renderizador interpola a linha ao vivo para o alvo, então a troca nunca
 * salta. Portado do renderizador de referência (Apache 2.0, ver NOTICE).
 */

export type OrbState =
  | "idle"
  | "wake"
  | "listen"
  | "easy"
  | "normal"
  | "hard"
  | "tool"
  | "speak"
  | "success"
  | "error";

export type Effort = "easy" | "normal" | "hard";

/** O que o app está fazendo agora, do ponto de vista do orbe. */
export type OrbPhase = "idle" | "listening" | "thinking" | "speaking" | "error";

export const PARAM_NAMES = [
  "morph",
  "ring",
  "spin",
  "flow",
  "fire",
  "pulse",
  "heat",
  "ember",
  "ripple",
  "glitch",
  "bright",
  "core",
  "effort",
  "energy",
  "flush",
  "scatter",
] as const;

export type ParamName = (typeof PARAM_NAMES)[number];

export const PARAM_INDEX = Object.fromEntries(PARAM_NAMES.map((name, i) => [name, i])) as Record<
  ParamName,
  number
>;

// morph: quanto a nuvem se abre em folhas; ring: giroscópio de ferramenta;
// spin/flow/pulse: velocidades; fire: fração de sinapses disparando;
// heat/ember: núcleo em fusão; ripple: ondas de voz; glitch: bandas de erro;
// bright/core: luz; effort: degrau do medidor; energy: redemoinho âmbar;
// flush: superfície âmbar; scatter: fios soltos.
//                morph ring  spin  flow  fire pulse heat  ember ripple glitch bright core effort energy flush scatter
export const ORB_PARAMS: Record<OrbState, readonly number[]> = {
  idle: [0.0, 0.0, 0.35, 0.1, 0.1, 0.5, 0.0, 0.0, 0.0, 0, 0.85, 0.15, 0, 0.05, 0.0, 0.0],
  wake: [0.04, 0.0, 0.7, 0.2, 0.35, 1.0, 0.15, 0.0, 0.3, 0, 1.15, 0.45, 0, 0.6, 1.0, 0.0],
  listen: [0.08, 0.0, 0.45, 0.2, 0.2, 0.8, 0.05, 0.0, 1.0, 0, 1.0, 0.3, 0, 0.2, 0.0, 0.12],
  easy: [0.4, 0.0, 0.6, 0.35, 0.25, 1.0, 0.12, 0.0, 0.0, 0, 1.0, 0.35, 1, 0.3, 0.0, 0.0],
  normal: [0.7, 0.0, 1.0, 0.6, 0.5, 1.6, 0.35, 0.15, 0.0, 0, 1.1, 0.5, 2, 0.55, 0.0, 0.0],
  hard: [1.0, 0.0, 2.0, 1.1, 0.97, 2.8, 0.95, 1.0, 0.0, 0, 1.3, 1.0, 3, 0.8, 0.0, 0.0],
  tool: [0.35, 0.9, 1.2, 0.8, 0.45, 2.0, 0.35, 0.0, 0.0, 0, 1.1, 0.55, 0, 0.45, 0.0, 0.0],
  speak: [0.62, 0.0, 0.8, 0.5, 0.6, 1.6, 0.3, 0.1, 0.0, 0, 1.15, 0.6, 0, 0.6, 0.0, 0.0],
  success: [0.04, 0.0, 0.6, 0.3, 0.3, 1.0, 0.2, 0.0, 0.0, 0, 1.3, 0.7, 0, 0.8, 0.6, 0.0],
  error: [0.2, 0.0, 0.2, 0.1, 0.05, 0.3, 0.0, 0.0, 0.0, 1, 0.7, 0.1, 0, 0.0, 0.0, 1.0],
};

/** Quanto tempo cada batida isolada segura o orbe (ms). */
export const WAKE_MS = 700;
export const DONE_MS = 1800;
export const ERROR_MS = 2600;

export type OrbInputs = {
  phase: OrbPhase;
  effort: Effort;
  /** Ferramentas rodando agora. */
  tools: number;
  /** performance.now() do último despertar / resposta concluída / falha. */
  wakeAt: number;
  doneAt: number;
  errorAt: number;
  now: number;
};

/** O estado a exibir. Falha vence, depois o despertar, depois o trabalho em curso. */
export function resolveOrbState(i: OrbInputs): OrbState {
  if (i.now - i.errorAt < ERROR_MS) return "error";
  if (i.now - i.wakeAt < WAKE_MS) return "wake";
  if (i.phase === "thinking") return i.tools > 0 ? "tool" : i.effort;
  if (i.phase === "speaking") return "speak";
  if (i.now - i.doneAt < DONE_MS) return "success";
  return i.phase === "listening" ? "listen" : "idle";
}

/** Linha de parâmetros viva, aproximada da linha do estado com constante `tau` (segundos). */
export class OrbParams {
  readonly v = Float32Array.from(ORB_PARAMS.idle);

  constructor(private readonly tau = 0.32) {}

  step(state: OrbState, dt: number): Float32Array {
    const target = ORB_PARAMS[state];
    const k = 1 - Math.exp(-Math.max(0, Math.min(dt, 0.25)) / this.tau);
    for (let j = 0; j < this.v.length; j++) this.v[j] += (target[j] - this.v[j]) * k;
    return this.v;
  }

  get(name: ParamName): number {
    return this.v[PARAM_INDEX[name]];
  }
}
