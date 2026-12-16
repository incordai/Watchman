// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pcmToWav } from "../../features/voice/model/voiceEngine";
import {
  directMobileSynthesize,
  directMobileSynthesizeStream,
  directMobileTranscribe,
  extractPcm16FromWavOrRaw,
  isDirectVoiceActive,
  resetDirectVoiceForTests,
  setDirectVoiceAuth,
} from "./directVoice";

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

describe("directMobileVoice (paired PWA -> VPS free voice)", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    resetDirectVoiceForTests();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    resetDirectVoiceForTests();
    vi.unstubAllGlobals();
  });

  it("sends raw WAV directly to /v1/link/u/{account}/audio/transcriptions/fast with Bearer deviceToken", async () => {
    setDirectVoiceAuth({ account: "acct-42", deviceToken: "dev-secret-tok" });
    expect(isDirectVoiceActive()).toBe(true);

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ text: "open youtube" }), {
        status: 200,
        headers: { "content-type": "application/json", "x-voice-route": "vps" },
      }),
    );

    const wav = pcmToWav(new Uint8Array(320));
    const text = await directMobileTranscribe(wav, "en", "youtube");
    expect(text).toBe("open youtube");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/v1/link/u/acct-42/audio/transcriptions/fast?language=en&prompt=youtube");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer dev-secret-tok");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("audio/wav");
  });

  it("cools down for 60s and returns null on VPS error so caller falls back to desktop relay", async () => {
    setDirectVoiceAuth({ account: "acct-42", deviceToken: "dev-secret-tok" });
    fetchMock.mockResolvedValueOnce(new Response("service unavailable", { status: 503 }));

    const result = await directMobileTranscribe(new Uint8Array([1, 2, 3, 4]), "en");
    expect(result).toBeNull();
    expect(isDirectVoiceActive()).toBe(false);
  });

  it("decodes SSE audio.chunk WAV payloads into Float32 PCM chunks cleanly", async () => {
    setDirectVoiceAuth({ account: "acct-42", deviceToken: "dev-secret-tok" });

    // Create a tiny 4-sample 16-bit PCM WAV chunk (0, 16384, -16384, 0)
    const pcm = new Uint8Array(8);
    const view = new DataView(pcm.buffer);
    view.setInt16(0, 0, true);
    view.setInt16(2, 16384, true);
    view.setInt16(4, -16384, true);
    view.setInt16(6, 0, true);
    const wav = pcmToWav(pcm, 24_000);
    expect(extractPcm16FromWavOrRaw(wav).byteLength).toBe(8);

    const ssePayload =
      `event: audio.chunk\n` +
      `data: ${JSON.stringify({ format: "wav", sample_rate: 24000, audio_b64: bytesToBase64(wav) })}\n\n` +
      `event: done\n` +
      `data: {"chunks":1}\n\n`;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(ssePayload));
        controller.close();
      },
    });
    fetchMock.mockResolvedValueOnce(
      new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream", "x-voice-route": "vps" },
      }),
    );

    const chunks: Float32Array[] = [];
    for await (const samples of directMobileSynthesizeStream("Hello mobile!", "af_heart", 1)) {
      chunks.push(samples);
    }

    expect(chunks).toHaveLength(1);
    expect(chunks[0].length).toBe(4);
    expect(chunks[0][1]).toBeCloseTo(0.5, 2);
    expect(chunks[0][2]).toBeCloseTo(-0.5, 2);
  });

  it("synthesizes non-streaming WAV directly from /v1/link/u/{account}/audio/speech", async () => {
    setDirectVoiceAuth({ account: "acct-42", deviceToken: "dev-secret-tok" });
    const wav = pcmToWav(new Uint8Array(64), 24_000);
    fetchMock.mockResolvedValueOnce(
      new Response(wav as unknown as BodyInit, {
        status: 200,
        headers: { "content-type": "audio/wav" },
      }),
    );

    const buf = await directMobileSynthesize("Ready.", "af_heart", 1);
    expect(buf).not.toBeNull();
    expect(buf!.byteLength).toBe(wav.byteLength);
  });
});
