/**
 * Reconhecimento de voz (STT) sobre a Web Speech API do navegador.
 *
 * Por que a Web Speech API: o WebView2 do Windows já traz o reconhecedor do
 * Chromium, então não há modelo para baixar nem servidor Python — o app segue
 * leve (~2 MB). O custo é de privacidade: nessa API o áudio é processado pelo
 * serviço do fabricante do navegador (Microsoft/Google), não no PC. Por isso a
 * voz vem desligada por padrão e a tela de Ajustes avisa isso.
 *
 * O reconhecedor é um só para o app inteiro: microfone é recurso exclusivo, e
 * chat e núcleo não podem ouvir ao mesmo tempo. Quem chama `startListening`
 * recebe os trechos por callback; o estado (status/interim) é observável com
 * `useSpeechStatus`/`useSpeechInterim` para os botões e o HUD.
 */

import { useSyncExternalStore } from "react";

// A lib DOM do TypeScript não declara SpeechRecognition: tipos mínimos do que
// usamos, com o prefixo `webkit` que o Chromium expõe.
interface RecognitionAlternative {
  transcript: string;
}

interface RecognitionResult {
  isFinal: boolean;
  readonly 0: RecognitionAlternative;
}

interface RecognitionResults {
  readonly length: number;
  readonly [index: number]: RecognitionResult;
}

interface RecognitionResultEvent {
  resultIndex: number;
  results: RecognitionResults;
}

interface RecognitionErrorEvent {
  error: string;
}

interface RecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: RecognitionResultEvent) => void) | null;
  onerror: ((event: RecognitionErrorEvent) => void) | null;
}

type RecognitionCtor = new () => RecognitionLike;

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: RecognitionCtor;
    webkitSpeechRecognition?: RecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export type SpeechStatus = "unsupported" | "idle" | "starting" | "listening" | "error";

/** `true` se este navegador/WebView expõe reconhecimento de voz. */
export function speechSupported(): boolean {
  return recognitionCtor() !== null;
}

const ERROR_MESSAGES: Record<string, string> = {
  "not-allowed": "Microfone bloqueado. Libere o acesso nas permissões do Windows/WebView e tente de novo.",
  "service-not-allowed": "O navegador bloqueou o serviço de reconhecimento de voz.",
  "audio-capture": "Nenhum microfone disponível.",
  network: "O reconhecedor do navegador precisa de internet e a rede falhou.",
  "language-not-supported": "Idioma não suportado pelo reconhecedor deste navegador.",
};

export function describeSpeechError(code: string): string {
  return ERROR_MESSAGES[code] ?? `Falha no reconhecimento de voz (${code}).`;
}

export interface ListenOptions {
  language: string;
  /** Ao fim da frase, reinicia para continuar ouvindo. */
  continuous: boolean;
  /** Cada trecho finalizado pelo reconhecedor (frase fechada). */
  onFinal: (text: string) => void;
  onError?: (message: string, code: string) => void;
}

let status: SpeechStatus = speechSupported() ? "idle" : "unsupported";
let interim = "";
/** O usuário quer o microfone ligado agora? */
let want = false;
let recognition: RecognitionLike | null = null;
let restartTimer: number | null = null;
let handlers: ListenOptions | null = null;
/** Depois de uma falha real, o `onend` não pode apagar o status de erro. */
let keepError = false;
const listeners = new Set<() => void>();

function emit(): void {
  for (const notify of listeners) notify();
}

function setStatus(next: SpeechStatus): void {
  if (next === status) return;
  status = next;
  emit();
}

function setInterim(next: string): void {
  if (next === interim) return;
  interim = next;
  emit();
}

function teardown(): void {
  want = false;
  if (restartTimer !== null) {
    window.clearTimeout(restartTimer);
    restartTimer = null;
  }
  const rec = recognition;
  recognition = null;
  if (rec) {
    rec.onstart = null;
    rec.onend = null;
    rec.onresult = null;
    rec.onerror = null;
    try {
      rec.abort();
    } catch {
      // já estava parado
    }
  }
  setInterim("");
}

function scheduleRestart(): void {
  if (restartTimer !== null) window.clearTimeout(restartTimer);
  restartTimer = window.setTimeout(() => {
    restartTimer = null;
    if (!want) return;
    spawn();
  }, 250);
}

function spawn(): void {
  const Ctor = recognitionCtor();
  if (!Ctor) {
    teardown();
    setStatus("unsupported");
    return;
  }

  const options = handlers;
  const rec = new Ctor();
  recognition = rec;
  rec.lang = options?.language ?? "pt-BR";
  // No Chromium o modo contínuo ainda encerra após silêncio: o reinício em
  // `onend` é o que mantém o microfone aberto; aqui deixamos sempre ligado.
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;

  rec.onstart = () => setStatus("listening");

  rec.onresult = (event) => {
    let partial = "";
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i];
      const text = result[0]?.transcript ?? "";
      if (result.isFinal) {
        const clean = text.trim();
        if (clean) options?.onFinal(clean);
      } else {
        partial += text;
      }
    }
    setInterim(partial.trim());
  };

  rec.onerror = (event) => {
    const code = event.error;
    // "no-speech" (silêncio) e "aborted" (parada nossa) são rotina.
    if (code === "no-speech" || code === "aborted") return;

    const message = describeSpeechError(code);
    // Sem microfone/rede não adianta reiniciar em laço: desliga e avisa.
    if (code === "not-allowed" || code === "service-not-allowed" || code === "audio-capture" || code === "network") {
      want = false;
    }
    keepError = true;
    setStatus("error");
    options?.onError?.(message, code);
  };

  rec.onend = () => {
    recognition = null;
    setInterim("");
    if (!want) {
      setStatus(keepError ? "error" : "idle");
      return;
    }
    if (handlers?.continuous) {
      scheduleRestart();
    } else {
      // modo de uma frase: terminou o trecho, fecha o microfone
      want = false;
      setStatus("idle");
    }
  };

  try {
    rec.start();
  } catch {
    // start() em cima de uma sessão ainda fechando: tenta de novo em seguida
    rec.onstart = null;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    recognition = null;
    scheduleRestart();
  }
}

/**
 * Abre o microfone e entrega os trechos reconhecidos em `onFinal`. Se já
 * houver sessão ativa, ela é trocada por esta.
 */
export function startListening(options: ListenOptions): void {
  if (!speechSupported()) {
    setStatus("unsupported");
    options.onError?.("Este navegador não expõe reconhecimento de voz.", "unsupported");
    return;
  }

  teardown();
  handlers = options;
  want = true;
  keepError = false;
  setStatus("starting");
  spawn();
}

/** Fecha o microfone e descarta os callbacks da sessão. */
export function stopListening(): void {
  teardown();
  handlers = null;
  keepError = false;
  setStatus("idle");
}

export function isListening(): boolean {
  return want;
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function useSpeechStatus(): SpeechStatus {
  return useSyncExternalStore(subscribe, () => status, () => status);
}

/** Trecho ainda em reconhecimento ("" quando não há nada em andamento). */
export function useSpeechInterim(): string {
  return useSyncExternalStore(subscribe, () => interim, () => interim);
}
