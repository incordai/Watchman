import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, fetchEngine, record } from "../../memory/model/memoryEngine";

/** One phrase transcribed on the CPU; far longer than a read may take. */
const TRANSCRIBE_TIMEOUT_MS = 120_000;

/*
 * Voice through the Incord engine. Watchman records and cuts the speech
 * (`voiceSegmenter`); the engine holds the speech-to-text model, downloads it,
 * and turns each phrase into text — the same place as every other model.
 *
 * PLANNED ENGINE CONTRACT — `incord-memory-service` does not serve these routes
 * yet. They are the whole of what Watchman needs, and every caller treats a 404
 * as "this engine has no voice", so the UI says so instead of failing:
 *
 *   GET    /v1/memory/voice/status
 *            → { installed: bool, downloading: bool, progress: 0..1,
 *                size_bytes: number, model: string, error?: string }
 *   POST   /v1/memory/voice/model/download  (body {})   → status, download started
 *   DELETE /v1/memory/voice/model                         → status, model removed
 *   POST   /v1/memory/voice/transcribe?language=<code>
 *            body: 16-bit little-endian PCM, mono, 16 kHz (application/octet-stream),
 *                  at most 30 s
 *            → { text: string }
 *            409 { error: "not-installed" } when the model is not downloaded
 */

export interface VoiceStatus {
  /** False when the engine has no voice routes at all. */
  available: boolean;
  installed: boolean;
  downloading: boolean;
  /** 0..1 while downloading. */
  progress: number;
  sizeBytes: number;
  model: string;
  error: string;
}

export const NO_VOICE: VoiceStatus = {
  available: false,
  installed: false,
  downloading: false,
  progress: 0,
  sizeBytes: 0,
  model: "",
  error: "",
};

export function parseVoiceStatus(body: unknown): VoiceStatus {
  const s = record(body);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    available: true,
    installed: s.installed === true,
    downloading: s.downloading === true,
    progress: Math.max(0, Math.min(1, num(s.progress))),
    sizeBytes: num(s.size_bytes),
    model: typeof s.model === "string" ? s.model : "",
    error: typeof s.error === "string" ? s.error : "",
  };
}

/** `engineJson` throws "memory engine answered 404" for a route the engine lacks. */
const isMissingRoute = (reason: unknown) =>
  reason instanceof Error && /\b404\b/.test(reason.message);

async function voiceCall(path: string, init?: RequestInit & { json?: unknown }): Promise<VoiceStatus> {
  try {
    return parseVoiceStatus(await engineJson(path, init));
  } catch (reason) {
    if (isMissingRoute(reason)) return NO_VOICE;
    throw reason;
  }
}

export const fetchVoiceStatus = () => voiceCall(ENGINE_API.voice.status);
export const downloadVoiceModel = () => voiceCall(ENGINE_API.voice.modelDownload, { json: {} });
export const removeVoiceModel = () => voiceCall(ENGINE_API.voice.model, { method: "DELETE" });

export class VoiceError extends Error {
  constructor(
    readonly code: "unavailable" | "not-installed" | "failed",
    message: string,
  ) {
    super(message);
  }
}

/** One phrase of 16 kHz mono PCM16 in, its text out. */
export async function transcribePhrase(pcm: Uint8Array, language: string): Promise<string> {
  const response = await fetchEngine(ENGINE_API.voice.transcribe(language), {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: pcm,
    // Transcribing a phrase on the CPU takes longer than a read.
    timeoutMs: TRANSCRIBE_TIMEOUT_MS,
  });
  if (response.status === 404) {
    throw new VoiceError("unavailable", "This Incord engine has no voice yet.");
  }
  if (response.status === 409) {
    throw new VoiceError("not-installed", "The voice model isn't downloaded. Get it in Settings › Voice.");
  }
  if (!response.ok) {
    throw new VoiceError("failed", `The engine could not transcribe (${response.status}).`);
  }
  const text = record(await response.json()).text;
  return typeof text === "string" ? text : "";
}

/** The language the model is told to expect: its primary subtag, as the dashboard sends it. */
export function languageCode(tag: string): string {
  const primary = tag.trim().split(/[-_]/)[0]?.toLowerCase() ?? "";
  return /^[a-z]{2,3}$/.test(primary) ? primary : "en";
}
