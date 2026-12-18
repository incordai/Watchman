// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_KEEP_WORD_CHARS,
  MAX_KEEP_WORDS,
  MAX_PROMPT_CHARS,
  NO_VOICE,
  VoiceError,
  engineKeepWords,
  enginePrompt,
  fetchVoiceStatus,
  languageCode,
  parseVoiceStatus,
  pcmToWav,
  transcribePhrase,
} from "./voiceEngine";

const reply = (status: number, body: unknown) =>
  vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

describe("voice engine client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads the engine's speech-to-text status", () => {
    expect(
      parseVoiceStatus({
        available: true,
        served_by: "local",
        loaded: false,
        device: "wgpu GPU",
        max_audio_secs: 30,
      }),
    ).toEqual({
      available: true,
      installed: true,
      loaded: false,
      device: "wgpu GPU",
      servedBy: "local",
      unreachable: "",
    });
    expect(parseVoiceStatus({ available: false, served_by: "none", device: null })).toEqual({
      available: true,
      installed: false,
      loaded: false,
      device: "",
      servedBy: "none",
      unreachable: "",
    });
  });

  it("asks the stt status route", async () => {
    const fetch = reply(200, { available: true, served_by: "local", loaded: true, device: "CPU" });
    vi.stubGlobal("fetch", fetch);
    await expect(fetchVoiceStatus()).resolves.toMatchObject({ installed: true, loaded: true });
    expect(String((fetch.mock.calls[0] as unknown as [string])[0])).toMatch(/\/v1\/memory\/stt\/status$/);
  });

  it("treats an engine without voice routes as no voice, not as an error", async () => {
    vi.stubGlobal("fetch", reply(404, { error: "not found" }));
    await expect(fetchVoiceStatus()).resolves.toEqual(NO_VOICE);
  });

  it("wraps the recorded PCM in a 16 kHz mono 16-bit WAV header", () => {
    const pcm = new Uint8Array([1, 2, 3, 4]);
    const wav = pcmToWav(pcm);
    const view = new DataView(wav.buffer);
    const text = (at: number, length: number) =>
      String.fromCharCode(...wav.slice(at, at + length));
    expect(wav.byteLength).toBe(48);
    expect(text(0, 4)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(40);
    expect(text(8, 4)).toBe("WAVE");
    expect(text(12, 4)).toBe("fmt ");
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(28, true)).toBe(32_000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(text(36, 4)).toBe("data");
    expect(view.getUint32(40, true)).toBe(4);
    expect([...wav.slice(44)]).toEqual([1, 2, 3, 4]);
  });

  it("sends a phrase as a WAV to the stt route and reads back its text", async () => {
    const fetch = reply(200, { text: "open the file", device: "wgpu GPU", audio_secs: 1.2, ms: 900 });
    vi.stubGlobal("fetch", fetch);
    await expect(transcribePhrase(new Uint8Array([1, 2]), "en")).resolves.toBe("open the file");
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/v1\/memory\/stt\/transcribe\?language=en$/);
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("content-type")).toBe("audio/wav");
    const body = init.body as Uint8Array;
    expect(String.fromCharCode(...body.slice(0, 4))).toBe("RIFF");
    expect(body.byteLength).toBe(46);
  });

  it("tells the model which words to expect, when given", async () => {
    const fetch = reply(200, { text: "Send." });
    vi.stubGlobal("fetch", fetch);
    await transcribePhrase(new Uint8Array([1, 2]), "en", "Send. Go. Submit.");
    const [url] = fetch.mock.calls[0] as unknown as [string];
    expect(url).toMatch(/\/stt\/transcribe\?language=en&prompt=Send\.%20Go\.%20Submit\.$/);
  });

  // The owner's lone "Go." scored inside the engine's noise range (Mac log, 2026-11-17) and was
  // dropped there; named as a keep word, the engine writes it anyway. Fails if the words do not
  // reach the engine as one comma-separated `keep_words`.
  it("names the command words the engine must not drop as noise, when given", async () => {
    const fetch = reply(200, { text: "Go." });
    vi.stubGlobal("fetch", fetch);
    await transcribePhrase(new Uint8Array([1, 2]), "en", "Send. Go.", "/w/app", ["go", "send it"]);
    const [url] = fetch.mock.calls[0] as unknown as [string];
    expect(url).toMatch(/\/stt\/transcribe\?language=en&prompt=Send\.%20Go\.&cwd=%2Fw%2Fapp&keep_words=go%2Csend%20it$/);
    await transcribePhrase(new Uint8Array([1, 2]), "en", "", "", []);
    expect((fetch.mock.calls[1] as unknown as [string])[0]).toMatch(/\/stt\/transcribe\?language=en$/);
  });

  // The engine refuses the whole phrase (400) for a keep word it does not accept: a long taught
  // phrase must never cost the owner their dictation. Fails if one reaches the engine.
  it("sends only keep words the engine accepts, the first ones first", async () => {
    const long = "a".repeat(MAX_KEEP_WORD_CHARS + 1);
    expect(engineKeepWords(["go", "Go ", "send it", long, "x,y", "", "stop\u0000", "hide\u0085","a".repeat(MAX_KEEP_WORD_CHARS)])).toEqual([
      "go",
      "send it",
      "a".repeat(MAX_KEEP_WORD_CHARS),
    ]);
    const many = Array.from({ length: MAX_KEEP_WORDS + 40 }, (_, i) => `w${i}`);
    expect(engineKeepWords(many)).toEqual(many.slice(0, MAX_KEEP_WORDS));
    const fetch = reply(200, { text: "" });
    vi.stubGlobal("fetch", fetch);
    await transcribePhrase(new Uint8Array([1, 2]), "en", "", "", ["go", long]);
    expect((fetch.mock.calls[0] as unknown as [string])[0]).toMatch(/&keep_words=go$/);
  });

  it("names why a phrase could not be transcribed", async () => {
    vi.stubGlobal("fetch", reply(503, { error: "no speech model" }));
    await expect(transcribePhrase(new Uint8Array(), "en")).rejects.toMatchObject({ code: "not-installed" });
    vi.stubGlobal("fetch", reply(413, { error: "too long" }));
    await expect(transcribePhrase(new Uint8Array(), "en")).rejects.toMatchObject({
      code: "failed",
      message: expect.stringContaining("30 seconds"),
    });
    vi.stubGlobal("fetch", reply(404, {}));
    await expect(transcribePhrase(new Uint8Array(), "en")).rejects.toMatchObject({ code: "unavailable" });
    vi.stubGlobal("fetch", reply(400, {}));
    await expect(transcribePhrase(new Uint8Array(), "en")).rejects.toBeInstanceOf(VoiceError);
  });

  it("tells the model the primary language", () => {
    expect(languageCode("en-GB")).toBe("en");
    expect(languageCode("hi_IN")).toBe("hi");
    expect(languageCode("")).toBe("en");
  });

  it("clamps overly long STT prompts below the engine's 600-char hard limit", () => {
    const huge = Array.from({ length: 120 }, (_, i) => `item${i}`).join(", ");
    expect(huge.length).toBeGreaterThan(600);
    const clamped = enginePrompt(huge);
    expect(clamped.length).toBeLessThanOrEqual(MAX_PROMPT_CHARS);
    expect(clamped.length).toBeGreaterThan(300);
  });
});
