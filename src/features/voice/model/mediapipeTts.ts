// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Module 1 — Google AI Edge / MediaPipe Local Streaming Neural TTS
 *
 * Runs official open-weight `.litertlm` neural TTS models (Kokoro-82M, Phonon-31M,
 * PocketTTS-100M) 100% locally on-device via `@mediapipe/tasks-audio` (WebGPU / WASM SIMD):
 *   - Zero API cost, zero cloud round-trip, zero 30s server cap, works offline.
 *   - Clause-by-clause streaming (`synthesizeStream`) emitting 24 kHz mono Float32Array PCM
 *     directly into Watchman's WebAudio playback & VRM lip-sync pipeline (`speech.ts`).
 *   - Downloads the `.litertlm` bundle ONCE into browser `CacheStorage` with live progress
 *     and automatically falls back from WebGPU (`GPU`) to WASM SIMD (`CPU`) if needed.
 */

import {
  FilesetResolver,
  TextToSpeech,
  type TextToSpeechAudioChunk,
  type TextToSpeechResult,
  type VoiceInfo,
} from "@mediapipe/tasks-audio";
import { appLog } from "../../../shared/appLog";
import { ENGINE_SAMPLE_RATE, paceFor } from "./engineSpeech";
import { fullWords } from "./speakable";

export type MediaPipeTtsModelId = "kokoro" | "phonon" | "pocket-tts";
export type MediaPipeDelegate = "GPU" | "CPU" | "NATIVE";
export type MediaPipeTtsStatus = "idle" | "downloading" | "loading" | "ready" | "error";

export interface MediaPipeTtsModelSpec {
  id: MediaPipeTtsModelId;
  label: string;
  description: string;
  defaultVoice: string;
  gpuUrl: string;
  cpuUrl: string;
  approxMB: number;
  fallbackVoices: readonly string[];
}

export const MEDIAPIPE_TTS_MODELS: Readonly<Record<MediaPipeTtsModelId, MediaPipeTtsModelSpec>> = {
  kokoro: {
    id: "kokoro",
    label: "Kokoro-82M (54 voices · WebGPU/CPU)",
    description: "Natural multilingual neural speech (~8× real-time on Apple Metal/WebGPU, ~350 MB RAM).",
    defaultVoice: "af_heart",
    gpuUrl: "https://huggingface.co/litert-community/Kokoro-82M/resolve/main/kokoro_int8_gpu_fp16.litertlm",
    cpuUrl: "https://huggingface.co/litert-community/Kokoro-82M/resolve/main/kokoro_int8_fp16.litertlm",
    approxMB: 281,
    fallbackVoices: [
      "af_heart",
      "af_bella",
      "af_sarah",
      "af_nicole",
      "af_sky",
      "am_adam",
      "am_michael",
      "bf_emma",
      "bf_isabella",
      "bm_george",
      "bm_lewis",
    ],
  },
  phonon: {
    id: "phonon",
    label: "Phonon-31M (Ultra-light · Fast CPU)",
    description: "Compact 31M English streaming voice tuned for lowest RAM & instant CPU synthesis.",
    defaultVoice: "freya",
    gpuUrl: "https://huggingface.co/litert-community/phonon-31m-en/resolve/main/phonon_int8.litertlm",
    cpuUrl: "https://huggingface.co/litert-community/phonon-31m-en/resolve/main/phonon_int8.litertlm",
    approxMB: 83,
    fallbackVoices: ["freya"],
  },
  "pocket-tts": {
    id: "pocket-tts",
    label: "PocketTTS-100M (Kyutai · English CPU)",
    description: "Expressive 100M English voice model by Kyutai optimized for on-device CPU synthesis.",
    defaultVoice: "alba",
    gpuUrl: "https://huggingface.co/litert-community/pocket-tts/resolve/main/pocket_tts_en_int8.litertlm",
    cpuUrl: "https://huggingface.co/litert-community/pocket-tts/resolve/main/pocket_tts_en_int8.litertlm",
    approxMB: 155,
    fallbackVoices: ["alba", "marius", "javert", "jean", "fantine", "cosette", "eponine", "azelma"],
  },
};

export const MEDIAPIPE_TTS_MODEL_LIST: readonly MediaPipeTtsModelSpec[] = [
  MEDIAPIPE_TTS_MODELS.kokoro,
  MEDIAPIPE_TTS_MODELS.phonon,
  MEDIAPIPE_TTS_MODELS["pocket-tts"],
];

export interface MediaPipeTtsState {
  status: MediaPipeTtsStatus;
  modelId: MediaPipeTtsModelId;
  delegate: MediaPipeDelegate | null;
  progressPct: number;
  downloadedMB: number;
  totalMB: number;
  voices: string[];
  cachedModels: MediaPipeTtsModelId[];
  lastLatencyMs: number | null;
  lastRtf: number | null;
  error: string;
}

const CACHE_NAME = "watchman-mediapipe-tts-v1";
const AUDIO_WASM_BASE = `${import.meta.env.BASE_URL}mediapipe-wasm/audio`;

interface ActiveEngine {
  modelId: MediaPipeTtsModelId;
  delegate: MediaPipeDelegate;
  instance: Pick<TextToSpeech, "synthesize" | "synthesizeStream" | "listVoices" | "cancel" | "close">;
  voices: string[];
}

export interface MediaPipeTtsTestBackend {
  create: (params: {
    modelId: MediaPipeTtsModelId;
    delegate: MediaPipeDelegate;
    modelUrl: string;
    modelBytes: Uint8Array;
  }) => Promise<Pick<TextToSpeech, "synthesize" | "synthesizeStream" | "listVoices" | "cancel" | "close">>;
  fetchModel?: (url: string) => Promise<Uint8Array>;
  hasWebGpu?: () => boolean;
}

let testBackend: MediaPipeTtsTestBackend | null = null;
let activeEngine: ActiveEngine | null = null;
let initInFlight: Promise<ActiveEngine> | null = null;

let state: MediaPipeTtsState = {
  status: "idle",
  modelId: "kokoro",
  delegate: null,
  progressPct: 0,
  downloadedMB: 0,
  totalMB: 0,
  voices: [...MEDIAPIPE_TTS_MODELS.kokoro.fallbackVoices],
  cachedModels: [],
  lastLatencyMs: null,
  lastRtf: null,
  error: "",
};

const listeners = new Set<() => void>();

function emitState(patch: Partial<MediaPipeTtsState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export function getMediaPipeTtsState(): MediaPipeTtsState {
  return state;
}

export function subscribeMediaPipeTtsState(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tests only: injects a mock MediaPipe TTS backend and resets singleton state. */
export function setMediaPipeTtsTestBackend(backend: MediaPipeTtsTestBackend | null): void {
  testBackend = backend;
  try {
    activeEngine?.instance.close();
  } catch {
    // ignore close error in tests
  }
  activeEngine = null;
  initInFlight = null;
  emitState({
    status: "idle",
    modelId: "kokoro",
    delegate: null,
    progressPct: 0,
    downloadedMB: 0,
    totalMB: 0,
    voices: [...MEDIAPIPE_TTS_MODELS.kokoro.fallbackVoices],
    cachedModels: [],
    lastLatencyMs: null,
    lastRtf: null,
    error: "",
  });
}

/**
 * Minimal 49-byte valid WebAssembly module containing one Relaxed-SIMD opcode
 * (`i8x16.relaxed_swizzle` = `0xfd 0x80 0x02`).
 *
 * `@mediapipe/tasks-audio@1.4.0`'s `audio_wasm_internal.wasm` is compiled with `-mrelaxed-simd`.
 * Chromium (Windows WebView2, Chrome, Edge) and Firefox validate this module cleanly (`true`),
 * whereas Apple Safari / macOS WKWebView rejects Relaxed-SIMD at module compile time (`false`).
 */
const WASM_RELAXED_SIMD_PROBE = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7b,
  0x03, 0x02, 0x01, 0x00,
  0x0a, 0x2b, 0x01, 0x29, 0x00,
  0xfd, 0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0xfd, 0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0xfd, 0x80, 0x02,
  0x0b,
]);

let cachedRelaxedSimdSupport: boolean | null = null;

/** Returns true when this WebView/browser can compile `@mediapipe/tasks-audio` Relaxed-SIMD WASM. */
export function supportsMediaPipeAudioWasm(): boolean {
  if (testBackend) return true;
  if (cachedRelaxedSimdSupport !== null) return cachedRelaxedSimdSupport;
  try {
    cachedRelaxedSimdSupport =
      typeof WebAssembly !== "undefined" &&
      typeof WebAssembly.validate === "function" &&
      WebAssembly.validate(WASM_RELAXED_SIMD_PROBE);
  } catch {
    cachedRelaxedSimdSupport = false;
  }
  return cachedRelaxedSimdSupport;
}

const NATIVE_WASM_JSPI =
  typeof WebAssembly !== "undefined" &&
  typeof (WebAssembly as unknown as { Suspending?: unknown }).Suspending === "function" &&
  typeof (WebAssembly as unknown as { promising?: unknown }).promising === "function";

/**
 * Safari / macOS WKWebView does not yet ship Wasm JSPI (`WebAssembly.Suspending` /
 * `WebAssembly.promising`). `@mediapipe/tasks-audio`'s Emscripten loader wraps 4
 * WebGPU-only async imports (`_emwgpuWaitAny`, `__asyncjs__mediapipe_map_buffer_jspi`,
 * `__asyncjs__ReadMappableBufferJs`, `__asyncjs__ReadBufferDataJs`) unconditionally at
 * WASM instantiation time even when running on CPU (which never suspends).
 *
 * Installing a pass-through shim when native JSPI is absent lets CPU TTS run cleanly on
 * macOS WKWebView while `hasWebGpuSupport()` gates the GPU delegate on real native JSPI.
 */
export function ensureWasmJspiCompatShim(
  wasmTarget: Record<string, unknown> = (typeof WebAssembly !== "undefined"
    ? (WebAssembly as unknown as Record<string, unknown>)
    : {}),
): boolean {
  let shimmed = false;
  if (typeof wasmTarget.Suspending !== "function") {
    wasmTarget.Suspending = function SuspendingCompatShim(fn: unknown) {
      return fn;
    };
    shimmed = true;
  }
  if (typeof wasmTarget.promising !== "function") {
    wasmTarget.promising = function promisingCompatShim(
      fn: (...args: unknown[]) => unknown,
    ) {
      return (...args: unknown[]) => Promise.resolve(fn(...args));
    };
    shimmed = true;
  }
  return shimmed;
}

function hasWebGpuSupport(): boolean {
  if (testBackend?.hasWebGpu) return testBackend.hasWebGpu();
  return (
    NATIVE_WASM_JSPI &&
    typeof navigator !== "undefined" &&
    "gpu" in navigator &&
    Boolean((navigator as { gpu?: unknown }).gpu)
  );
}

/** Linearly resamples mono float32 PCM to `targetRate` Hz when a model's native rate differs. */
export function resampleFloat32(samples: Float32Array, fromRate: number, toRate = ENGINE_SAMPLE_RATE): Float32Array {
  if (!samples.length || fromRate === toRate || fromRate <= 0 || toRate <= 0) {
    return samples;
  }
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const left = Math.floor(pos);
    const right = Math.min(left + 1, samples.length - 1);
    const frac = pos - left;
    out[i] = samples[left]! + (samples[right]! - samples[left]!) * frac;
  }
  return out;
}

/** Encodes mono float32 PCM (`[-1, 1]`) into a standard 16-bit PCM WAV `ArrayBuffer`. */
export function float32ToWavArrayBuffer(samples: Float32Array, sampleRate = ENGINE_SAMPLE_RATE): ArrayBuffer {
  const byteLength = samples.length * 2;
  const buf = new ArrayBuffer(44 + byteLength);
  const view = new DataView(buf);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + byteLength, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, byteLength, true);
  let ptr = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(ptr, clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767), true);
    ptr += 2;
  }
  return buf;
}

async function openModelCache(): Promise<Cache | null> {
  try {
    if (typeof caches === "undefined") return null;
    return await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

/** Refreshes which MediaPipe TTS models are already cached offline on this device. */
export async function refreshCachedMediaPipeTtsModels(): Promise<MediaPipeTtsModelId[]> {
  const cache = await openModelCache();
  if (!cache) return [];
  const found: MediaPipeTtsModelId[] = [];
  for (const spec of MEDIAPIPE_TTS_MODEL_LIST) {
    const hitGpu = await cache.match(spec.gpuUrl).catch(() => undefined);
    const hitCpu = spec.cpuUrl !== spec.gpuUrl ? await cache.match(spec.cpuUrl).catch(() => undefined) : undefined;
    if (hitGpu || hitCpu) found.push(spec.id);
  }
  emitState({ cachedModels: found });
  return found;
}

async function loadModelBytesWithCache(
  modelId: MediaPipeTtsModelId,
  url: string,
  approxMB: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (testBackend?.fetchModel) {
    return testBackend.fetchModel(url);
  }

  const cache = await openModelCache();
  const cached = cache ? await cache.match(url).catch(() => undefined) : undefined;
  if (cached) {
    const buf = new Uint8Array(await cached.arrayBuffer());
    emitState({
      status: "loading",
      modelId,
      progressPct: 100,
      downloadedMB: Math.round((buf.byteLength / (1024 * 1024)) * 10) / 10,
      totalMB: Math.round((buf.byteLength / (1024 * 1024)) * 10) / 10,
      error: "",
    });
    return buf;
  }

  emitState({
    status: "downloading",
    modelId,
    progressPct: 0,
    downloadedMB: 0,
    totalMB: approxMB,
    error: "",
  });

  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Failed to download MediaPipe TTS model (${response.status} ${response.statusText})`);
  }

  const contentLength = Number(response.headers.get("content-length") || 0);
  const totalBytes = contentLength > 0 ? contentLength : approxMB * 1024 * 1024;
  const totalMB = Math.round((totalBytes / (1024 * 1024)) * 10) / 10;

  let bytes: Uint8Array;
  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    let lastReportAt = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        const now = Date.now();
        if (now - lastReportAt > 120) {
          lastReportAt = now;
          const pct = Math.min(99, Math.round((received / Math.max(1, totalBytes)) * 100));
          emitState({
            status: "downloading",
            modelId,
            progressPct: pct,
            downloadedMB: Math.round((received / (1024 * 1024)) * 10) / 10,
            totalMB,
          });
        }
      }
    }
    bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    bytes = new Uint8Array(await response.arrayBuffer());
  }

  if (cache) {
    try {
      const cacheBuf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      await cache.put(
        url,
        new Response(cacheBuf, {
          headers: { "Content-Type": "application/octet-stream", "Content-Length": String(bytes.byteLength) },
        }),
      );
    } catch {
      // CacheStorage quota full or private context — still usable in memory for this session.
    }
  }

  emitState({
    status: "loading",
    modelId,
    progressPct: 100,
    downloadedMB: Math.round((bytes.byteLength / (1024 * 1024)) * 10) / 10,
    totalMB: Math.round((bytes.byteLength / (1024 * 1024)) * 10) / 10,
  });
  return bytes;
}

async function createRealMediaPipeTts(
  modelBytes: Uint8Array,
  delegate: "GPU" | "CPU",
  defaultVoiceId: string,
): Promise<TextToSpeech> {
  ensureWasmJspiCompatShim();
  const wasmFileset = await FilesetResolver.forAudioTasks(AUDIO_WASM_BASE);
  return TextToSpeech.createFromOptions(wasmFileset, {
    baseOptions: {
      modelAssetBuffer: modelBytes,
      delegate,
    },
    defaultVoiceId,
  });
}

async function ensureMediaPipeTtsEngine(
  modelId: MediaPipeTtsModelId,
  signal?: AbortSignal,
): Promise<ActiveEngine> {
  if (activeEngine && activeEngine.modelId === modelId) {
    return activeEngine;
  }
  if (initInFlight) {
    const existing = await initInFlight;
    if (existing.modelId === modelId) return existing;
  }

  const boot = (async (): Promise<ActiveEngine> => {
    const spec = MEDIAPIPE_TTS_MODELS[modelId] ?? MEDIAPIPE_TTS_MODELS.kokoro;
    const preferGpu = hasWebGpuSupport() && spec.gpuUrl !== spec.cpuUrl;
    const delegatesToTry: Array<"GPU" | "CPU"> = preferGpu ? ["GPU", "CPU"] : ["CPU"];
    let lastError: unknown = null;

    if (activeEngine) {
      try {
        activeEngine.instance.close();
      } catch {
        // ignore close errors during model switch
      }
      activeEngine = null;
    }

    for (const delegate of delegatesToTry) {
      const url = delegate === "GPU" ? spec.gpuUrl : spec.cpuUrl;
      try {
        const bytes = await loadModelBytesWithCache(modelId, url, spec.approxMB, signal);
        emitState({ status: "loading", modelId, delegate, error: "" });
        const instance = testBackend
          ? await testBackend.create({ modelId, delegate, modelUrl: url, modelBytes: bytes })
          : await createRealMediaPipeTts(bytes, delegate, spec.defaultVoice);
        let listedVoices: string[] = [];
        try {
          const raw: VoiceInfo[] = await instance.listVoices();
          listedVoices = raw.map((v) => v.voiceId).filter(Boolean);
        } catch {
          // Some bundles omit voice metadata; use curated spec fallback list.
        }
        const voices = listedVoices.length > 0 ? listedVoices : [...spec.fallbackVoices];
        const ready: ActiveEngine = { modelId, delegate, instance, voices };
        activeEngine = ready;
        const cached = await refreshCachedMediaPipeTtsModels();
        emitState({
          status: "ready",
          modelId,
          delegate,
          progressPct: 100,
          voices,
          cachedModels: cached.includes(modelId) ? cached : [...cached, modelId],
          error: "",
        });
        appLog("voice.mediapipe_tts_ready", `model=${modelId} delegate=${delegate} voices=${voices.length}`);
        return ready;
      } catch (err) {
        lastError = err;
        if (signal?.aborted) throw err;
        appLog("voice.mediapipe_tts_delegate_failed", `model=${modelId} delegate=${delegate} error=${String(err).slice(0, 160)}`);
      }
    }

    const message = lastError instanceof Error ? lastError.message : String(lastError ?? "Unknown MediaPipe TTS error");
    emitState({ status: "error", modelId, error: message });
    throw lastError instanceof Error ? lastError : new Error(message);
  })();

  initInFlight = boot;
  try {
    return await boot;
  } finally {
    if (initInFlight === boot) initInFlight = null;
  }
}

/** Pre-downloads and loads a MediaPipe TTS model so the first spoken sentence is instant. */
export async function preloadMediaPipeTts(
  modelId: MediaPipeTtsModelId = state.modelId,
  signal?: AbortSignal,
): Promise<MediaPipeTtsState> {
  if (!supportsMediaPipeAudioWasm()) {
    emitState({
      status: "ready",
      modelId: "kokoro",
      delegate: "NATIVE",
      progressPct: 100,
      voices: [...MEDIAPIPE_TTS_MODELS.kokoro.fallbackVoices],
      error: "",
    });
    appLog(
      "voice.mediapipe_tts_native_engine",
      "reason=webkit_no_relaxed_simd engine=inmem_kokoro",
    );
    return getMediaPipeTtsState();
  }
  await ensureMediaPipeTtsEngine(modelId, signal);
  return getMediaPipeTtsState();
}

/** Cancels any active MediaPipe synthesis immediately (called by `stopSpeaking()`). */
export function cancelMediaPipeTts(): void {
  try {
    activeEngine?.instance.cancel();
  } catch {
    // ignore cancel error
  }
}

/** Deletes cached `.litertlm` files from `CacheStorage` and unloads the active model. */
export async function clearMediaPipeTtsCache(): Promise<void> {
  try {
    activeEngine?.instance.close();
  } catch {
    // ignore
  }
  activeEngine = null;
  initInFlight = null;
  if (typeof caches !== "undefined") {
    await caches.delete(CACHE_NAME).catch(() => false);
  }
  emitState({
    status: "idle",
    delegate: null,
    progressPct: 0,
    downloadedMB: 0,
    totalMB: 0,
    cachedModels: [],
    lastLatencyMs: null,
    lastRtf: null,
    error: "",
  });
}

/**
 * Streams 24 kHz mono `Float32Array` PCM chunks directly from on-device MediaPipe TTS
 * (`@mediapipe/tasks-audio` `TextToSpeech.synthesizeStream`), ready for Watchman's WebAudio timeline.
 */
export async function* mediapipeSynthesizeStream(
  text: string,
  options?: {
    modelId?: MediaPipeTtsModelId;
    voiceId?: string;
    speed?: number;
    signal?: AbortSignal;
  },
): AsyncGenerator<Float32Array> {
  const cleanText = fullWords(text).trim();
  if (!cleanText) return;
  const signal = options?.signal;
  signal?.throwIfAborted();

  const modelId = options?.modelId ?? state.modelId;
  const spec = MEDIAPIPE_TTS_MODELS[modelId] ?? MEDIAPIPE_TTS_MODELS.kokoro;
  const engine = await ensureMediaPipeTtsEngine(modelId, signal);
  signal?.throwIfAborted();

  const requestedVoice = options?.voiceId?.trim();
  const voiceId =
    requestedVoice && (engine.voices.length === 0 || engine.voices.includes(requestedVoice))
      ? requestedVoice
      : engine.voices[0] || spec.defaultVoice;

  const startedAt = performance.now();
  let firstChunkMs: number | null = null;
  let totalSamples = 0;

  const onAbort = () => {
    try {
      engine.instance.cancel();
    } catch {
      // ignore
    }
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  let stream: Awaited<ReturnType<TextToSpeech["synthesizeStream"]>> | null = null;
  try {
    stream = await engine.instance.synthesizeStream(cleanText, { voiceId }, true);
    for (;;) {
      signal?.throwIfAborted();
      const chunk: TextToSpeechAudioChunk | null = await stream.readNext();
      if (!chunk) break;
      if (chunk.samples && chunk.samples.length > 0) {
        const resampled = resampleFloat32(chunk.samples, chunk.sampleRateHz || ENGINE_SAMPLE_RATE, ENGINE_SAMPLE_RATE);
        if (firstChunkMs === null) {
          firstChunkMs = Math.round(performance.now() - startedAt);
        }
        totalSamples += resampled.length;
        yield resampled;
      }
      if (chunk.isFinal) break;
    }
    const elapsedMs = Math.max(1, performance.now() - startedAt);
    const audioSec = totalSamples / ENGINE_SAMPLE_RATE;
    const rtf = audioSec > 0 ? Math.round((elapsedMs / 1000 / audioSec) * 100) / 100 : null;
    emitState({
      lastLatencyMs: firstChunkMs ?? Math.round(elapsedMs),
      lastRtf: rtf,
    });
    appLog(
      "voice.mediapipe_tts_stream",
      `model=${modelId} delegate=${engine.delegate} voice=${voiceId} ttfa_ms=${firstChunkMs ?? Math.round(elapsedMs)} audio_s=${audioSec.toFixed(2)} rtf=${rtf ?? 0} speed=${options?.speed ?? paceFor(cleanText)}`,
    );
  } finally {
    signal?.removeEventListener("abort", onAbort);
    try {
      stream?.close();
    } catch {
      // ignore close error
    }
  }
}

/** Synthesizes a full utterance into a 24 kHz mono WAV `ArrayBuffer` via local MediaPipe TTS. */
export async function mediapipeSynthesizeWav(
  text: string,
  options?: {
    modelId?: MediaPipeTtsModelId;
    voiceId?: string;
    signal?: AbortSignal;
  },
): Promise<ArrayBuffer> {
  const cleanText = fullWords(text).trim();
  const modelId = options?.modelId ?? state.modelId;
  const spec = MEDIAPIPE_TTS_MODELS[modelId] ?? MEDIAPIPE_TTS_MODELS.kokoro;
  const engine = await ensureMediaPipeTtsEngine(modelId, options?.signal);
  const voiceId = options?.voiceId?.trim() || engine.voices[0] || spec.defaultVoice;
  const startedAt = performance.now();
  const res: TextToSpeechResult = await engine.instance.synthesize(cleanText, { voiceId });
  const resampled = resampleFloat32(res.samples, res.sampleRateHz || ENGINE_SAMPLE_RATE, ENGINE_SAMPLE_RATE);
  const elapsedMs = Math.max(1, performance.now() - startedAt);
  const audioSec = resampled.length / ENGINE_SAMPLE_RATE;
  const rtf = audioSec > 0 ? Math.round((elapsedMs / 1000 / audioSec) * 100) / 100 : null;
  emitState({ lastLatencyMs: Math.round(elapsedMs), lastRtf: rtf });
  return float32ToWavArrayBuffer(resampled, ENGINE_SAMPLE_RATE);
}
