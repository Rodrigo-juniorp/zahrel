/**
 * Catálogo de microfones e captura do dispositivo escolhido.
 *
 * `enumerateDevices()` só revela os nomes depois que a permissão de microfone
 * é concedida (antes disso o Chromium devolve entradas sem rótulo). O teste de
 * nível em Ajustes usa `openMicrophoneStream(deviceId)` para confirmar qual
 * microfone é; o reconhecimento de voz (ver `speech.ts`) usa a mesma captura e
 * entrega a faixa de áudio ao `SpeechRecognition.start(track)`.
 */

export interface MicrophoneInfo {
  deviceId: string;
  label: string;
  /** `true` para o pseudodispositivo "default" do Chromium (padrão do Windows). */
  isDefault: boolean;
  /** `false` quando o navegador esconde o nome até a permissão ser concedida. */
  labelKnown: boolean;
}

export function microphonesSupported(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.mediaDevices?.enumerateDevices === "function";
}

/**
 * Lista as entradas de áudio. Entradas sem `deviceId` (escondidas até a
 * permissão) e o alias "communications" (mesmo aparelho do padrão, usado para
 * chamadas) são descartados para não duplicar opções.
 */
export async function listMicrophones(): Promise<MicrophoneInfo[]> {
  if (!microphonesSupported()) return [];
  let devices: MediaDeviceInfo[];
  try {
    devices = await navigator.mediaDevices.enumerateDevices();
  } catch {
    return [];
  }

  const result: MicrophoneInfo[] = [];
  let unnamed = 0;
  for (const device of devices) {
    if (device.kind !== "audioinput") continue;
    if (!device.deviceId) continue;
    if (device.deviceId === "communications") continue;

    const isDefault = device.deviceId === "default";
    const known = device.label.trim().length > 0;
    let label: string;
    if (known) {
      label = device.label.trim();
    } else if (isDefault) {
      label = "Microfone padrão do sistema";
    } else {
      unnamed += 1;
      label = `Microfone ${unnamed}`;
    }
    result.push({ deviceId: device.deviceId, label, isDefault, labelKnown: known });
  }
  return result;
}

/**
 * Pede acesso ao microfone só para desbloquear os nomes na lista e fecha a
 * captura em seguida (não deixa o microfone aberto).
 */
export async function unlockMicrophoneLabels(): Promise<boolean> {
  if (typeof navigator === "undefined" || typeof navigator.mediaDevices?.getUserMedia !== "function") {
    return false;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
    return true;
  } catch {
    return false;
  }
}

/**
 * Abre um stream de áudio do microfone escolhido. Sem `deviceId` usa o
 * padrão do sistema (`exact` garante que o Chromium não troque de aparelho
 * silenciosamente quando o escolhido não existe).
 */
export function openMicrophoneStream(deviceId?: string): Promise<MediaStream> {
  if (typeof navigator === "undefined" || typeof navigator.mediaDevices?.getUserMedia !== "function") {
    return Promise.reject(Object.assign(new Error("microfone indisponível"), { name: "NotSupportedError" }));
  }
  const audio: MediaTrackConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };
  if (deviceId) {
    audio.deviceId = { exact: deviceId };
  }
  return navigator.mediaDevices.getUserMedia({ audio });
}

/** Códigos de falha da captura usados por `speech.ts` e pela UI. */
export type MicrophoneErrorCode = "not-allowed" | "device-not-found" | "device-busy" | "unsupported";

export interface MicrophoneFailure {
  message: string;
  code: MicrophoneErrorCode;
}

export function describeMicrophoneError(error: unknown): MicrophoneFailure {
  const name =
    error && typeof error === "object" && "name" in error ? String((error as { name: unknown }).name) : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return {
        message: "Microfone bloqueado. Libere o acesso nas permissões do Windows e tente de novo.",
        code: "not-allowed",
      };
    case "NotFoundError":
    case "OverconstrainedError":
      return {
        message: "Microfone selecionado não encontrado. Escolha outro em Ajustes → Voz ou volte ao padrão.",
        code: "device-not-found",
      };
    case "NotReadableError":
    case "AbortError":
      return { message: "O microfone está em uso por outro programa.", code: "device-busy" };
    default:
      return { message: "Não foi possível abrir o microfone selecionado.", code: "unsupported" };
  }
}

/**
 * Mede o nível (0..1) do stream em tempo real para o teste de microfone.
 * Devolve a função que para a medição e libera o AudioContext; quem chamou
 * continua responsável por encerrar as tracks do stream.
 */
export function startLevelMeter(stream: MediaStream, onLevel: (level: number) => void): () => void {
  const Ctx =
    typeof window !== "undefined"
      ? window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;
  if (!Ctx) return () => {};

  const context = new Ctx();
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  source.connect(analyser);
  const samples = new Uint8Array(analyser.fftSize);
  let frame = 0;
  let stopped = false;

  const tick = () => {
    if (stopped) return;
    analyser.getByteTimeDomainData(samples);
    let sum = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const centered = (samples[i] - 128) / 128;
      sum += centered * centered;
    }
    const rms = Math.sqrt(sum / samples.length);
    // Fala típica fica bem abaixo de 0,3 de RMS; o fator 4 dá barra visível.
    onLevel(Math.min(1, rms * 4));
    frame = window.requestAnimationFrame(tick);
  };
  frame = window.requestAnimationFrame(tick);

  return () => {
    stopped = true;
    window.cancelAnimationFrame(frame);
    try {
      source.disconnect();
    } catch {
      // já desconectado
    }
    void context.close().catch(() => {});
  };
}
