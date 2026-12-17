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
 *
 * Microfone escolhido: quando `ListenOptions.deviceId` está preenchido e o
 * navegador suporta `SpeechRecognition.start(audioTrack)` (Chrome/Edge 135+),
 * a captura é aberta com `getUserMedia({ audio: { deviceId: { exact } } })` e
 * a faixa de áudio é entregue ao reconhecedor — ele ouve exatamente o aparelho
 * escolhido em Ajustes, não só o padrão do sistema. Se o WebView for antigo,
 * cai no microfone padrão (a UI de Ajustes avisa).
 *
 * Motor alternativo ("whisper"): grava o microfone escolhido em WAV 16 kHz
 * (Web Audio), detecta o fim da frase pelo silêncio e transcreve no PC com
 * whisper.cpp (backend Rust, modelo baixado sob demanda em Ajustes). Nesse
 * motor o áudio nunca sai da máquina — sem internet, sem serviço de nuvem.
 * A frase fechada chega pelo mesmo `onFinal`.
 */

import { useSyncExternalStore } from "react";
import { transcribeAudio } from "./api";
import { describeMicrophoneError, openMicrophoneStream, type MicrophoneFailure } from "./microphones";
import type { VoiceEngine } from "./types";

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
  /** Chrome 135+ aceita uma faixa de áudio: `start(track)` reconhece dela. */
  start(track?: MediaStreamTrack): void;
  stop(): void;
  abort(): void;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: RecognitionResultEvent) => void) | null;
  onerror: ((event: RecognitionErrorEvent) => void) | null;
}

type RecognitionCtor = {
  new (): RecognitionLike;
  prototype: RecognitionLike;
};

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

/**
 * `true` se o `SpeechRecognition.start` aceita uma faixa de áudio (Chrome/Edge
 * 135+). Sem isso, o reconhecimento só usa o microfone padrão do sistema — a
 * escolha de microfone em Ajustes continua valendo para o teste de nível.
 * Não dá para checar por `start.length`: o Blink expõe o overload opcional com
 * aridade 0 mesmo quando aceita a track. Então a checagem é pela versão do
 * motor no user agent (Chrome/Chromium 135+ ou Edge 135+, caso do WebView2).
 */
export function supportsTrackInput(): boolean {
  const Ctor = recognitionCtor();
  if (!Ctor || typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  const edge = ua.match(/Edg\/(\d+)/);
  const chrome = ua.match(/Chrome\/(\d+)/);
  const major = edge ? Number(edge[1]) : chrome ? Number(chrome[1]) : NaN;
  return Number.isFinite(major) && major >= 135;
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
  /** Microfone escolhido em Ajustes; vazio/ausente = padrão do sistema. */
  deviceId?: string;
  /** Motor de STT: "navegador" (Web Speech) ou "whisper" (local). */
  engine?: VoiceEngine;
  /** Modelo Whisper quando `engine === "whisper"`: "base" ou "small". */
  whisperModel?: string;
  /** Cada trecho finalizado pelo reconhecedor (frase fechada). */
  onFinal: (text: string) => void;
  onError?: (message: string, code: string) => void;
}

// Começa em "idle" mesmo sem Web Speech: o motor Whisper local dispensa a API
// do navegador, e o caminho do navegador confere o suporte ao iniciar.
let status: SpeechStatus = "idle";
let interim = "";
/** O usuário quer o microfone ligado agora? */
let want = false;
let recognition: RecognitionLike | null = null;
let restartTimer: number | null = null;
let handlers: ListenOptions | null = null;
/** Depois de uma falha real, o `onend` não pode apagar o status de erro. */
let keepError = false;
/** Captura do microfone escolhido: fica viva entre reinícios do contínuo. */
let micStream: MediaStream | null = null;
let micDeviceId = "";
/** Invalida aberturas assíncronas de microfone que ficaram obsoletas. */
let openToken = 0;
/** Encerra a captura do motor Whisper (áudio + contexto), se houver uma. */
let whisperStop: (() => void) | null = null;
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

function stopMicStream(): void {
  const stream = micStream;
  micStream = null;
  micDeviceId = "";
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // faixa já encerrada
    }
  }
}

function teardown(): void {
  want = false;
  openToken += 1;
  const paraWhisper = whisperStop;
  whisperStop = null;
  paraWhisper?.();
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
  stopMicStream();
  setInterim("");
}

function scheduleRestart(): void {
  if (restartTimer !== null) window.clearTimeout(restartTimer);
  restartTimer = window.setTimeout(() => {
    restartTimer = null;
    if (!want) return;
    scheduleSpawn();
  }, 250);
}

type MicTrackResult = { track: MediaStreamTrack } | { failure: MicrophoneFailure } | null;

/**
 * Abre (ou reusa, no reinício do contínuo) a captura do microfone escolhido.
 * Devolve `null` quando a abertura virou obsoleta (sessão fechada/trocada
 * durante o getUserMedia) — nesse caso o stream já foi fechado.
 */
async function ensureMicTrack(deviceId: string, token: number): Promise<MicTrackResult> {
  if (micStream && micDeviceId === deviceId) {
    const live = micStream.getAudioTracks().find((track) => track.readyState === "live");
    if (live) return { track: live };
  }

  stopMicStream();
  try {
    const stream = await openMicrophoneStream(deviceId);
    if (token !== openToken) {
      for (const track of stream.getTracks()) track.stop();
      return null;
    }
    const track = stream.getAudioTracks()[0];
    if (!track) {
      for (const other of stream.getTracks()) other.stop();
      return { failure: { message: "O microfone selecionado não forneceu áudio.", code: "device-not-found" } };
    }
    micStream = stream;
    micDeviceId = deviceId;
    return { track };
  } catch (error) {
    return { failure: describeMicrophoneError(error) };
  }
}

/**
 * Prepara o microfone escolhido e inicia o reconhecimento nele. Sem escolha —
 * ou em WebView sem suporte a `start(track)` — cai no microfone padrão.
 */
function scheduleSpawn(): void {
  const options = handlers;
  const deviceId = options?.deviceId ?? "";
  if (!deviceId || !supportsTrackInput()) {
    spawnRecognition(null);
    return;
  }

  const token = ++openToken;
  void ensureMicTrack(deviceId, token).then((result) => {
    if (token !== openToken || !want || handlers !== options || result === null) return;
    if ("failure" in result) {
      want = false;
      keepError = true;
      setStatus("error");
      options?.onError?.(result.failure.message, result.failure.code);
      return;
    }
    spawnRecognition(result.track);
  });
}

function spawnRecognition(track: MediaStreamTrack | null): void {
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
    let finished = false;
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i];
      const text = result[0]?.transcript ?? "";
      if (result.isFinal) {
        const clean = text.trim();
        if (clean) {
          finished = true;
          options?.onFinal(clean);
        }
      } else {
        partial += text;
      }
    }
    setInterim(finished && !options?.continuous ? "" : partial.trim());
    if (finished && !options?.continuous && want) {
      // Modo de uma frase: o reconhecedor é criado com `continuous = true`
      // (para o contínuo sobreviver a pausas), então encerramos aqui após o
      // primeiro trecho final — antes ele ficava ouvindo até parar na mão.
      want = false;
      try {
        rec.stop();
      } catch {
        // já encerrou junto
      }
    }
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
    rec.start(track ?? undefined);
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

// --- Motor Whisper local ----------------------------------------------------
// Grava em WAV 16 kHz mono, fecha a frase após ~0,9 s de silêncio (depois de
// ter ouvido voz) e transcreve no PC via backend Rust. O áudio nunca sai daqui.

const WHISPER_SAMPLE_RATE = 16_000;
const WHISPER_SILENCE_MS = 900;
const WHISPER_SPEECH_RMS = 0.02;
const WHISPER_SILENCE_RMS = 0.012;
const WHISPER_MAX_MS = 60_000;

function encodeWavPcm16(samples: Float32Array, sampleRate: number): Uint8Array {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
  return new Uint8Array(buffer);
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function resample16k(input: Float32Array, fromRate: number): Float32Array {
  if (fromRate === WHISPER_SAMPLE_RATE) return input;
  const ratio = fromRate / WHISPER_SAMPLE_RATE;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i += 1) {
    const pos = i * ratio;
    const j = Math.floor(pos);
    const frac = pos - j;
    const a = input[j] ?? 0;
    const b = input[Math.min(j + 1, input.length - 1)] ?? 0;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

function startWhisperCapture(options: ListenOptions, stream: MediaStream): void {
  const Ctx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) {
    for (const track of stream.getTracks()) track.stop();
    want = false;
    keepError = true;
    setStatus("error");
    options.onError?.("Este navegador não expõe áudio para o Whisper local.", "unsupported");
    return;
  }

  const ctx = new Ctx({ sampleRate: WHISPER_SAMPLE_RATE });
  void ctx.resume().catch(() => {});
  const source = ctx.createMediaStreamSource(stream);
  const processor = ctx.createScriptProcessor(4096, 1, 1);

  let chunks: Float32Array[] = [];
  let totalSamples = 0;
  let speechSeen = false;
  let silenceMs = 0;
  let startedAt = performance.now();
  let transcribing = false;
  let stopped = false;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    processor.onaudioprocess = null;
    try {
      source.disconnect();
      processor.disconnect();
    } catch {
      // já encerrado
    }
    void ctx.close().catch(() => {});
    for (const track of stream.getTracks()) track.stop();
  };
  whisperStop = stop;

  const finalize = () => {
    if (totalSamples === 0 || transcribing) return;
    transcribing = true;
    const merged = new Float32Array(totalSamples);
    let offset = 0;
    for (const part of chunks) {
      merged.set(part, offset);
      offset += part.length;
    }
    chunks = [];
    totalSamples = 0;
    speechSeen = false;
    silenceMs = 0;
    startedAt = performance.now();

    const base64 = bytesToBase64(encodeWavPcm16(merged, WHISPER_SAMPLE_RATE));
    transcribeAudio(base64, options.language, options.whisperModel ?? "base")
      .then((text) => {
        if (stopped) return;
        const clean = text.trim();
        if (clean) options.onFinal(clean);
        transcribing = false;
        if (!options.continuous) stopListening();
      })
      .catch((error: unknown) => {
        if (stopped) return;
        transcribing = false;
        options.onError?.(
          `Falha ao transcrever com o Whisper local: ${(error as Error)?.message ?? String(error)}`,
          "whisper-failed",
        );
        if (!options.continuous) stopListening();
      });
  };

  processor.onaudioprocess = (event) => {
    if (stopped || transcribing) return;
    const raw = event.inputBuffer.getChannelData(0);
    let sum = 0;
    for (let i = 0; i < raw.length; i += 1) sum += raw[i] * raw[i];
    const rms = Math.sqrt(sum / Math.max(1, raw.length));
    const chunk = resample16k(Float32Array.from(raw), ctx.sampleRate);
    chunks.push(chunk);
    totalSamples += chunk.length;

    if (rms > WHISPER_SPEECH_RMS) {
      speechSeen = true;
      silenceMs = 0;
    } else if (speechSeen && rms <= WHISPER_SILENCE_RMS) {
      silenceMs += (raw.length / ctx.sampleRate) * 1000;
    }

    if (speechSeen && silenceMs >= WHISPER_SILENCE_MS) finalize();
    else if (performance.now() - startedAt >= WHISPER_MAX_MS) finalize();
  };

  source.connect(processor);
  processor.connect(ctx.destination);
  setStatus("listening");
}

function startWhisper(options: ListenOptions): void {
  teardown();
  handlers = options;
  want = true;
  keepError = false;
  setStatus("starting");
  const token = ++openToken;
  void openMicrophoneStream(options.deviceId || undefined)
    .then((stream) => {
      if (token !== openToken || !want || handlers !== options) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      startWhisperCapture(options, stream);
    })
    .catch((error: unknown) => {
      if (token !== openToken || !want || handlers !== options) return;
      const failure = describeMicrophoneError(error);
      want = false;
      keepError = true;
      setStatus("error");
      options.onError?.(failure.message, failure.code);
    });
}

/**
 * Abre o microfone e entrega os trechos reconhecidos em `onFinal`. Se já
 * houver sessão ativa, ela é trocada por esta.
 */
export function startListening(options: ListenOptions): void {
  if (options.engine === "whisper") {
    startWhisper(options);
    return;
  }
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
  scheduleSpawn();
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
