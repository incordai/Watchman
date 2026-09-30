import { PhraseSegmenter, isNonSpeech, toPcm16 } from "./voiceSegmenter";
import { transcribePhrase, VoiceError } from "./voiceEngine";

/*
 * Dictation into a chat box: record the microphone, cut it into phrases at the
 * pauses, send each phrase to the Incord engine, and hand back its words in the
 * order they were spoken. The dashboard's `NativeRecognition`, with the engine
 * in place of the app's own model.
 */

export type DictationState = "idle" | "listening" | "transcribing";

/** A running microphone: 16 kHz mono samples, until stopped. */
export interface Capture {
  stop(): void;
}
export type OpenCapture = (onSamples: (samples: Float32Array) => void) => Promise<Capture>;

const WORKLET_URL = "/voice/mic-worklet.js";

/** The real microphone, resampled to the model's 16 kHz by the audio context. */
export const openMicrophone: OpenCapture = async (onSamples) => {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioContext({ sampleRate: 16_000 });
    await ctx.audioWorklet.addModule(WORKLET_URL);
    const node = new AudioWorkletNode(ctx, "watchman-mic");
    node.port.onmessage = (event) => onSamples(event.data as Float32Array);
    ctx.createMediaStreamSource(stream).connect(node);
  } catch (reason) {
    stream.getTracks().forEach((track) => track.stop());
    void ctx?.close();
    throw reason;
  }
  const opened = ctx;
  return {
    stop() {
      // The tracks MUST stop: a stream left open keeps the microphone light on.
      stream.getTracks().forEach((track) => track.stop());
      void opened.close();
    },
  };
};

/** A refused microphone, told apart by its fix. */
export function microphoneError(reason: unknown): string {
  const name = (reason as { name?: string } | null)?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Microphone access is off for Watchman. Allow it in your system's privacy settings.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No microphone was found on this machine.";
  }
  return `Microphone unavailable: ${name || String(reason)}`;
}

export interface DictationEvents {
  onText: (text: string) => void;
  onState: (state: DictationState) => void;
  onError: (message: string) => void;
  /** The speaker started or paused a phrase — hands-free waits while they talk. */
  onSpeaking?: (speaking: boolean) => void;
}

/** One microphone, one dictation: starting in one box stops any other. */
let active: Dictation | null = null;

export class Dictation {
  private live = false;
  private failed = false;
  private capture: Capture | null = null;
  private segmenter = new PhraseSegmenter();
  /** Phrases are transcribed one after another, and typed in the order spoken. */
  private queue: Promise<void> = Promise.resolve();
  private pending = 0;

  constructor(
    private readonly events: DictationEvents,
    private readonly language: () => string,
    private readonly open: OpenCapture = openMicrophone,
    private readonly transcribe: typeof transcribePhrase = transcribePhrase,
  ) {}

  get listening() {
    return this.live;
  }

  start(): void {
    if (this.live) return;
    if (active && active !== this) active.abort();
    active = this;
    this.live = true;
    this.failed = false;
    this.segmenter = new PhraseSegmenter();
    this.events.onState("listening");
    this.open((samples) => this.samples(samples)).then(
      (capture) => {
        if (this.live) this.capture = capture;
        else capture.stop(); // stopped while the microphone was opening
      },
      (reason: unknown) => this.fail(microphoneError(reason)),
    );
  }

  /** Stops listening; the phrase in progress is still transcribed. */
  stop(): void {
    if (!this.live) return;
    this.live = false;
    this.capture?.stop();
    this.capture = null;
    const last = this.segmenter.flush();
    if (last) this.enqueue(last);
    void this.queue.then(() => {
      if (active === this) active = null;
      if (!this.live) this.events.onState("idle");
    });
  }

  /** Stops at once; anything not yet transcribed is dropped. */
  abort(): void {
    this.failed = true;
    this.stop();
  }

  /** Feeds samples directly; the microphone does this through `open`. */
  samples(samples: Float32Array): void {
    if (!this.live) return;
    const was = this.segmenter.speaking;
    for (const phrase of this.segmenter.push(samples)) this.enqueue(phrase);
    if (this.segmenter.speaking !== was) this.events.onSpeaking?.(this.segmenter.speaking);
  }

  private enqueue(phrase: Float32Array): void {
    const pcm = toPcm16(phrase);
    this.pending++;
    this.events.onState("transcribing");
    this.queue = this.queue.then(async () => {
      try {
        if (this.failed) return;
        const text = await this.transcribe(pcm, this.language());
        if (!this.failed && !isNonSpeech(text)) this.events.onText(text.trim());
      } catch (reason) {
        this.fail(reason instanceof VoiceError ? reason.message : `Voice failed: ${String(reason)}`);
      } finally {
        this.pending--;
        if (this.pending === 0 && !this.failed) this.events.onState(this.live ? "listening" : "idle");
      }
    });
  }

  private fail(message: string): void {
    if (this.failed) return;
    this.failed = true;
    this.events.onError(message);
    this.stop();
  }
}

/** The words that, spoken last, send the message. */
const SEND_WORDS = /\s*\b(send|go|submit|enter)[.!?,]*\s*$/i;

/** Splits a spoken "send" off the end: the text to type, and whether to send. */
export function spokenSend(text: string): { text: string; send: boolean } {
  if (!SEND_WORDS.test(text)) return { text, send: false };
  return { text: text.replace(SEND_WORDS, "").trim(), send: true };
}
