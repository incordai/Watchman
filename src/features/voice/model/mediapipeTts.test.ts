// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import type { TextToSpeechAudioChunk, TextToSpeechStream } from "@mediapipe/tasks-audio";
import {
  ensureWasmJspiCompatShim,
  float32ToWavArrayBuffer,
  getMediaPipeTtsState,
  MEDIAPIPE_TTS_MODELS,
  mediapipeSynthesizeStream,
  mediapipeSynthesizeWav,
  preloadMediaPipeTts,
  resampleFloat32,
  setMediaPipeTtsTestBackend,
} from "./mediapipeTts";
import { ENGINE_SAMPLE_RATE } from "./engineSpeech";

afterEach(() => {
  setMediaPipeTtsTestBackend(null);
});

function makeMockStream(chunks: TextToSpeechAudioChunk[]): TextToSpeechStream {
  let idx = 0;
  return {
    readNext: vi.fn(async () => (idx < chunks.length ? chunks[idx++]! : null)),
    pushText: vi.fn(async () => undefined),
    finishInput: vi.fn(async () => undefined),
    cancel: vi.fn(),
    close: vi.fn(),
    [Symbol.asyncIterator]() {
      return {
        next: async () => {
          const v = idx < chunks.length ? chunks[idx++]! : null;
          return v ? { done: false, value: v } : { done: true, value: undefined };
        },
      };
    },
  } as unknown as TextToSpeechStream;
}

describe("Module 1 — MediaPipe Local Streaming Neural TTS", () => {
  it("streams 24 kHz mono Float32Array chunks and records TTFA/RTF telemetry", async () => {
    const chunkA = new Float32Array([0.1, 0.2, 0.3, 0.4]);
    const chunkB = new Float32Array([-0.2, -0.1, 0.0, 0.1]);
    const seenUrls: string[] = [];

    setMediaPipeTtsTestBackend({
      hasWebGpu: () => true,
      fetchModel: async (url) => {
        seenUrls.push(url);
        return new Uint8Array([1, 2, 3, 4]);
      },
      create: async () => ({
        listVoices: async () => [
          { voiceId: "af_heart", displayName: "Heart", locale: "en-US", sampleRateHz: 24000, isDownloaded: true },
          { voiceId: "bf_emma", displayName: "Emma", locale: "en-GB", sampleRateHz: 24000, isDownloaded: true },
        ],
        synthesizeStream: async () =>
          makeMockStream([
            { samples: chunkA, sampleRateHz: 24000, chunkIndex: 0, isFinal: false },
            { samples: chunkB, sampleRateHz: 24000, chunkIndex: 1, isFinal: true },
          ]),
        synthesize: async () => ({ samples: chunkA, sampleRateHz: 24000 }),
        cancel: vi.fn(),
        close: vi.fn(),
      }),
    });

    const out: Float32Array[] = [];
    for await (const samples of mediapipeSynthesizeStream("Hello from Watchman!", {
      modelId: "kokoro",
      voiceId: "bf_emma",
    })) {
      out.push(samples);
    }

    expect(seenUrls).toEqual([MEDIAPIPE_TTS_MODELS.kokoro.gpuUrl]);
    expect(out.length).toBe(2);
    expect(Array.from(out[0]!)).toEqual(Array.from(chunkA));
    expect(Array.from(out[1]!)).toEqual(Array.from(chunkB));

    const st = getMediaPipeTtsState();
    expect(st.status).toBe("ready");
    expect(st.delegate).toBe("GPU");
    expect(st.voices).toEqual(["af_heart", "bf_emma"]);
    expect(st.lastLatencyMs).not.toBeNull();
  });

  it("automatically falls back from GPU delegate to CPU delegate with CPU model URL when GPU init fails", async () => {
    const attempts: Array<{ delegate: string; url: string }> = [];

    setMediaPipeTtsTestBackend({
      hasWebGpu: () => true,
      fetchModel: async () => new Uint8Array([9, 8, 7]),
      create: async ({ delegate, modelUrl }) => {
        attempts.push({ delegate, url: modelUrl });
        if (delegate === "GPU") {
          throw new Error("WebGPU adapter unavailable");
        }
        return {
          listVoices: async () => [],
          synthesizeStream: async () => makeMockStream([]),
          synthesize: async () => ({ samples: new Float32Array([0.25, -0.25]), sampleRateHz: 16000 }),
          cancel: vi.fn(),
          close: vi.fn(),
        };
      },
    });

    const st = await preloadMediaPipeTts("kokoro");
    expect(st.status).toBe("ready");
    expect(st.delegate).toBe("CPU");
    expect(attempts).toEqual([
      { delegate: "GPU", url: MEDIAPIPE_TTS_MODELS.kokoro.gpuUrl },
      { delegate: "CPU", url: MEDIAPIPE_TTS_MODELS.kokoro.cpuUrl },
    ]);

    // Also verifies unary WAV synthesis + 16kHz -> 24kHz resampling
    const wav = await mediapipeSynthesizeWav("Fallback test", { modelId: "kokoro" });
    const header = new TextDecoder().decode(new Uint8Array(wav.slice(0, 4)));
    expect(header).toBe("RIFF");
    expect(wav.byteLength).toBeGreaterThan(44);
  });

  it("resamples mono PCM cleanly to 24 kHz and encodes valid RIFF/WAVE headers", () => {
    const src = new Float32Array(1600).fill(0.5);
    const dst = resampleFloat32(src, 16000, ENGINE_SAMPLE_RATE);
    expect(dst.length).toBe(2400);
    expect(dst[100]).toBeCloseTo(0.5, 4);

    const wav = float32ToWavArrayBuffer(dst, ENGINE_SAMPLE_RATE);
    const view = new DataView(wav);
    expect(view.getUint32(24, true)).toBe(ENGINE_SAMPLE_RATE);
    expect(view.getUint16(34, true)).toBe(16);
    expect(wav.byteLength).toBe(44 + dst.length * 2);
  });

  it("installs a WKWebView/Safari JSPI compat shim when WebAssembly.Suspending is absent", async () => {
    const fakeWasm: Record<string, unknown> = {};
    expect(ensureWasmJspiCompatShim(fakeWasm)).toBe(true);
    expect(typeof fakeWasm.Suspending).toBe("function");
    expect(typeof fakeWasm.promising).toBe("function");

    const rawFn = (x: number) => x * 2;
    const Suspending = fakeWasm.Suspending as new (fn: typeof rawFn) => typeof rawFn;
    const wrapped = new Suspending(rawFn);
    expect(wrapped).toBe(rawFn);

    const promising = fakeWasm.promising as (fn: typeof rawFn) => (x: number) => Promise<number>;
    await expect(promising(rawFn)(21)).resolves.toBe(42);
    expect(ensureWasmJspiCompatShim(fakeWasm)).toBe(false);
  });
});
