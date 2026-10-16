import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, fetchEngine } from "../../memory/model/memoryEngine";

/*
 * The Incord engine's own voice (text to speech beside its speech-to-text
 * model). One sentence per request: the first is heard while the next is being
 * made. Called by speech.ts (`speak`), which plays what comes back and falls
 * back to the system's voices when the engine has none or fails.
 *
 * ENGINE CONTRACT (incord-memory-service, /v1/memory/tts):
 *   POST /speak  {text, voice?, speed?} → audio/wav (24 kHz mono 16-bit),
 *                headers x-audio-seconds, x-synthesis-ms; text ≤ 5000 chars,
 *                speed 0.5–2.0; 400 bad voice/text/speed, 413 too long, 503 no model
 *   GET  /voices → {voices: string[], default: string}
 *   GET  /status → {available, served_by, loaded, max_text_chars}
 * The first request after ten idle minutes loads the model (about 3 s).
 */

/** The engine's own default voice, used until the owner picks another. */
export const DEFAULT_ENGINE_VOICE = "af_heart";
/** Making one sentence; the first after an idle spell also loads the model. */
const SPEAK_TIMEOUT_MS = 30_000;

export type EngineVoices = { voices: string[]; defaultVoice: string };

/** The voices the engine can speak with; none when it has no speech model. */
export async function fetchEngineVoices(): Promise<EngineVoices> {
  const body = (await engineJson(ENGINE_API.voice.voices)) as { voices?: unknown; default?: unknown };
  const voices = Array.isArray(body.voices) ? body.voices.filter((v): v is string => typeof v === "string") : [];
  const defaultVoice = typeof body.default === "string" && body.default ? body.default : DEFAULT_ENGINE_VOICE;
  return { voices, defaultVoice };
}

/** One sentence as WAV bytes, in `voice`. Throws with the engine's reason on a refusal. */
export async function synthesize(
  text: string,
  voice: string,
  signal?: AbortSignal,
  speed = 1,
): Promise<ArrayBuffer> {
  const response = await fetchEngine(ENGINE_API.voice.speak, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text, voice: voice || DEFAULT_ENGINE_VOICE, speed }),
    signal,
    timeoutMs: SPEAK_TIMEOUT_MS,
  });
  if (!response.ok) {
    const reason = await response.text().catch(() => "");
    throw new Error(`the engine could not speak (${response.status})${reason ? `: ${reason.slice(0, 200)}` : ""}`);
  }
  return response.arrayBuffer();
}
