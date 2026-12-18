// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { directMobileTranscribe, isDirectVoiceActive } from "../../../platform/link/directVoice";
import { engineJson, fetchEngine, record } from "../../memory/model/memoryEngine";
import { parseDownload, type ModelDownload } from "./modelDownloads";
import { isVoiceDiverting, observeVoiceResponseHeaders, waitUntilVoiceRouteReady } from "./voiceRouteState";

/** The first phrase also loads the model; far longer than a read may take. */
const TRANSCRIBE_TIMEOUT_MS = 120_000;
/** What `voiceSegmenter` records: mono 16-bit PCM at this rate. */
const PCM_SAMPLE_RATE = 16_000;
/** Most keep words the engine takes on /stt/transcribe (engine `stt.rs` `MAX_KEEP_WORDS`). */
export const MAX_KEEP_WORDS = 160;
/** Longest keep word the engine takes, in characters (engine `stt.rs` `MAX_KEEP_WORD_CHARS`). */
export const MAX_KEEP_WORD_CHARS = 40;
/** Longest STT prompt the engine accepts (`stt.rs` `MAX_PROMPT_CHARS = 600`); keep a safety margin. */
export const MAX_PROMPT_CHARS = 580;

/**
 * Clamp and sanitize an STT prompt so it never triggers an HTTP 400 from Inmem's
 * `MAX_PROMPT_CHARS = 600` guard (strips control chars and trims cleanly at a separator).
 */
export function enginePrompt(prompt: string): string {
  const plain = prompt.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  if (plain.length <= MAX_PROMPT_CHARS) return plain;
  const slice = plain.slice(0, MAX_PROMPT_CHARS);
  const cut = Math.max(slice.lastIndexOf(","), slice.lastIndexOf(" "));
  return (cut > MAX_PROMPT_CHARS * 0.6 ? slice.slice(0, cut) : slice).trim();
}

/**
 * The keep words the engine accepts, in the order given: trimmed and lowercased, once each, none
 * empty, none with a comma (the list's separator) or a control character, none longer than
 * `MAX_KEEP_WORD_CHARS`, and the first `MAX_KEEP_WORDS` only. The engine refuses the whole phrase
 * for one it does not accept, so a long taught phrase is left out here instead.
 */
export function engineKeepWords(words: readonly string[]): string[] {
  const kept = new Set<string>();
  for (const word of words) {
    const plain = word.trim().toLowerCase();
    if (!plain || plain.length > MAX_KEEP_WORD_CHARS || /[,\u0000-\u001f\u007f-\u009f]/.test(plain)) continue;
    kept.add(plain);
    if (kept.size === MAX_KEEP_WORDS) break;
  }
  return [...kept];
}

/*
 * Voice through the Incord engine. Watchman records and cuts the speech
 * (`voiceSegmenter`); the engine holds the speech-to-text model beside its
 * embedding model and turns each phrase into text. The model ships with the
 * engine, so there is nothing to download or remove here.
 *
 * ENGINE CONTRACT (Inmem, /v1/memory/stt):
 *
 *   GET  /v1/memory/stt/status
 *          → { available: bool, served_by: "local"|"shared"|"none",
 *              loaded: bool, device: string|null, max_audio_secs: number }
 *   POST /v1/memory/stt/transcribe?language=<2-3 letter code>
 *          body: one phrase as a 16-bit PCM WAV, at most 30 s and 4 MiB
 *          → { text, device, audio_secs, ms }; text is "" for silence
 *          400 not a 16-bit PCM WAV or a bad language · 413 longer than 30 s
 *          503 this engine has no speech model
 *
 * An engine without these routes answers 404, which every caller treats as
 * "this engine has no voice", so the UI says so instead of failing. The model
 * loads on the first phrase (slower) and unloads after ten idle minutes.
 */

export interface VoiceStatus {
  /** False when the engine has no voice routes at all. */
  available: boolean;
  /** The engine has a speech model to use, here or on its shared service. */
  installed: boolean;
  /** The model is in memory now; otherwise the next phrase loads it first. */
  loaded: boolean;
  /** Where it runs ("wgpu GPU", "CPU (…)", "shared service"), when known. */
  device: string;
  /** "local", "shared" or "none". */
  servedBy: string;
  /** Why the engine could not be asked at all; "" when it answered. */
  unreachable: string;
  /**
   * Where the speech model's download stands, as the engine reports it. Absent
   * from an engine too old to fetch models itself.
   */
  download?: ModelDownload;
}

export const NO_VOICE: VoiceStatus = {
  available: false,
  installed: false,
  loaded: false,
  device: "",
  servedBy: "none",
  unreachable: "",
};

export function parseVoiceStatus(body: unknown): VoiceStatus {
  const s = record(body);
  const download = parseDownload(s.download);
  return {
    available: true,
    installed: s.available === true,
    loaded: s.loaded === true,
    device: typeof s.device === "string" ? s.device : "",
    servedBy: typeof s.served_by === "string" ? s.served_by : "none",
    unreachable: "",
    ...(download ? { download } : {}),
  };
}

/** `engineJson` throws "memory engine answered 404" for a route the engine lacks. */
const isMissingRoute = (reason: unknown) =>
  reason instanceof Error && /\b404\b/.test(reason.message);

export async function fetchVoiceStatus(): Promise<VoiceStatus> {
  if (isDirectVoiceActive()) {
    return {
      available: true,
      installed: true,
      loaded: true,
      device: "Incord VPS (direct)",
      servedBy: "vps",
      unreachable: "",
    };
  }
  try {
    return parseVoiceStatus(await engineJson(ENGINE_API.voice.status));
  } catch (reason) {
    if (isMissingRoute(reason)) return NO_VOICE;
    throw reason;
  }
}

export class VoiceError extends Error {
  constructor(
    readonly code: "unavailable" | "not-installed" | "failed",
    message: string,
  ) {
    super(message);
  }
}

/** Raw mono 16-bit little-endian PCM wrapped in a 44-byte WAV header. */
export function pcmToWav(pcm: Uint8Array, sampleRate = PCM_SAMPLE_RATE): Uint8Array {
  const channels = 1;
  const bytesPerSample = 2;
  const wav = new Uint8Array(44 + pcm.byteLength);
  const view = new DataView(wav.buffer);
  const ascii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(at + i, text.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + pcm.byteLength, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * bytesPerSample, true);
  view.setUint16(32, channels * bytesPerSample, true);
  view.setUint16(34, bytesPerSample * 8, true);
  ascii(36, "data");
  view.setUint32(40, pcm.byteLength, true);
  wav.set(pcm, 44);
  return wav;
}

/**
 * One phrase of 16 kHz mono PCM16 in, its text out. `prompt` names words the
 * model should expect; called by dictation.ts with the spoken send words.
 * `cwd`, the open project's folder, adds that project's own words on the engine
 * (Incord-STT-Small only). `keepWords` (dictation.ts's `SEND_WORDS`, and voice command phrases
 * where commands run) are written by the engine even when it scores them as noise, so a lone quiet
 * "go" still sends; only those it accepts are sent (`engineKeepWords`).
 */
export async function transcribePhrase(
  pcm: Uint8Array,
  language: string,
  prompt = "",
  cwd = "",
  keepWords: readonly string[] = [],
): Promise<string> {
  const wav = pcmToWav(pcm);
  const safePrompt = enginePrompt(prompt);
  if (isDirectVoiceActive()) {
    const direct = await directMobileTranscribe(wav, language, safePrompt);
    if (direct !== null) return direct;
  }
  if (isVoiceDiverting()) await waitUntilVoiceRouteReady();
  const response = await fetchEngine(ENGINE_API.voice.transcribe(language, safePrompt, cwd, engineKeepWords(keepWords)), {
    method: "POST",
    headers: { "content-type": "audio/wav" },
    body: wav,
    timeoutMs: TRANSCRIBE_TIMEOUT_MS,
  });
  observeVoiceResponseHeaders(response.headers);
  if (response.status === 404) {
    throw new VoiceError("unavailable", "This Incord engine has no voice yet.");
  }
  if (response.status === 503) {
    // The engine says where the model's download stands ("…is downloading (40%)…").
    const said = await response.json().then(
      (body: unknown) => record(body).error,
      () => undefined,
    );
    throw new VoiceError(
      "not-installed",
      typeof said === "string" && said ? said : "This Incord engine has no speech model yet.",
    );
  }
  if (response.status === 413) {
    throw new VoiceError("failed", "That phrase was longer than 30 seconds.");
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
