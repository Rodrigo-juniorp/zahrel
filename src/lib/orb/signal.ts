/**
 * Canal mínimo entre o chat e o orbe da sidebar.
 *
 * O chat sabe quando está pensando/respondendo; a sidebar desenha o orbe. Um
 * store externo evita passar o estado por toda a árvore e evita re-renderizar
 * o chat a cada troca de fase.
 */

import { useSyncExternalStore } from "react";
import type { OrbPhase } from "./params";

let phase: OrbPhase = "idle";
const listeners = new Set<() => void>();

export function setOrbPhase(next: OrbPhase): void {
  if (next === phase) return;
  phase = next;
  for (const notify of listeners) notify();
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function useOrbPhase(): OrbPhase {
  return useSyncExternalStore(subscribe, () => phase, () => phase);
}

/** Fase atual sem se inscrever — útil para status/diagnóstico. */
export function getOrbPhase(): OrbPhase {
  return phase;
}
