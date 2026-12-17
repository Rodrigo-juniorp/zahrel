/**
 * Configurações do app, compartilhadas entre as telas.
 *
 * Chat, núcleo e ajustes precisam da mesma configuração de voz. Antes cada tela
 * guardava a sua cópia e só a de Ajustes lia o `localStorage`, então o idioma
 * escolhido nunca chegava a quem usa o microfone. Aqui existe uma fonte única,
 * persistida em `zahrel.settings.v2` no mesmo formato de antes (para não perder
 * o que já estava salvo) e observável com `useSyncExternalStore`.
 */

import { useSyncExternalStore } from "react";
import type { VoiceConfig, VoiceEngine } from "./types";

export const SETTINGS_KEY = "zahrel.settings.v2";

/** Voz: entrada pelo microfone e leitura das respostas em voz alta. */
export interface VoiceSettings extends VoiceConfig {
  /** Ler a resposta em voz alta quando a geração termina (TTS). */
  speakReplies: boolean;
  /** `deviceId` do microfone escolhido no catálogo; "" = padrão do sistema. */
  deviceId: string;
  /** Motor de STT: Web Speech do navegador ou Whisper local (whisper.cpp). */
  engine: VoiceEngine;
  /** Modelo Whisper escolhido: "base" (rápido) ou "small" (mais preciso). */
  whisperModel: string;
}

export interface ProviderSettings {
  openai: { enabled: boolean; apiKey?: string };
  anthropic: { enabled: boolean; apiKey?: string };
  google: { enabled: boolean; apiKey?: string };
}

export interface AppSettings {
  voice: VoiceSettings;
  providers: ProviderSettings;
}

export const DEFAULT_VOICE: VoiceSettings = {
  enabled: false,
  permission: "unknown",
  continuous: false,
  language: "pt-BR",
  speakReplies: false,
  deviceId: "",
  engine: "navegador",
  whisperModel: "base",
};

export const DEFAULT_PROVIDERS: ProviderSettings = {
  openai: { enabled: false },
  anthropic: { enabled: false },
  google: { enabled: false },
};

/** Formato gravado: mantém os nomes antigos (`voiceConfig`/`providerConfigs`). */
interface StoredSettings {
  voiceConfig?: Partial<VoiceSettings>;
  providerConfigs?: Partial<ProviderSettings>;
  timestamp?: string;
}

function mergeProviders(patch?: Partial<ProviderSettings>): ProviderSettings {
  if (!patch) return { ...DEFAULT_PROVIDERS };
  return {
    openai: { ...DEFAULT_PROVIDERS.openai, ...(patch.openai ?? {}) },
    anthropic: { ...DEFAULT_PROVIDERS.anthropic, ...(patch.anthropic ?? {}) },
    google: { ...DEFAULT_PROVIDERS.google, ...(patch.google ?? {}) },
  };
}

function read(): AppSettings {
  const empty: AppSettings = { voice: { ...DEFAULT_VOICE }, providers: { ...DEFAULT_PROVIDERS } };
  if (typeof localStorage === "undefined") return empty;

  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as StoredSettings;
    return {
      voice: { ...DEFAULT_VOICE, ...(parsed.voiceConfig ?? {}) },
      providers: mergeProviders(parsed.providerConfigs),
    };
  } catch {
    return empty;
  }
}

let current: AppSettings = read();
const listeners = new Set<() => void>();

function emit(): void {
  for (const notify of listeners) notify();
}

function persist(): void {
  if (typeof localStorage === "undefined") return;
  try {
    const stored: StoredSettings = {
      voiceConfig: current.voice,
      providerConfigs: current.providers,
      timestamp: new Date().toISOString(),
    };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(stored));
  } catch {
    // quota cheia: a sessão segue com o valor em memória
  }
}

export function getSettings(): AppSettings {
  return current;
}

/** Atualiza só a voz. Persiste na hora: o microfone do chat lê isto. */
export function setVoice(patch: Partial<VoiceSettings>): void {
  current = { ...current, voice: { ...current.voice, ...patch } };
  persist();
  emit();
}

export function setProviders(providers: ProviderSettings): void {
  current = { ...current, providers };
  persist();
  emit();
}

/** Relê o que está no armazenamento (botão "carregar"). */
export function reloadSettings(): void {
  current = read();
  emit();
}

/** Grava o estado atual mesmo sem mudança (botão "salvar"). */
export function saveSettings(): void {
  persist();
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function useSettings(): AppSettings {
  return useSyncExternalStore(subscribe, getSettings, getSettings);
}

export function useVoice(): VoiceSettings {
  return useSyncExternalStore(subscribe, () => current.voice, () => current.voice);
}
