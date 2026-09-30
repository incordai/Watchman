import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NO_VOICE,
  VoiceError,
  fetchVoiceStatus,
  languageCode,
  parseVoiceStatus,
  transcribePhrase,
} from "./voiceEngine";

const reply = (status: number, body: unknown) =>
  vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

describe("voice engine client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads the model's status", () => {
    expect(
      parseVoiceStatus({ installed: false, downloading: true, progress: 0.42, size_bytes: 268_000_000, model: "incord-stt-small" }),
    ).toEqual({
      available: true,
      installed: false,
      downloading: true,
      progress: 0.42,
      sizeBytes: 268_000_000,
      model: "incord-stt-small",
      error: "",
    });
    expect(parseVoiceStatus({ progress: 7 }).progress).toBe(1);
  });

  it("treats an engine without voice routes as no voice, not as an error", async () => {
    vi.stubGlobal("fetch", reply(404, { error: "not found" }));
    await expect(fetchVoiceStatus()).resolves.toEqual(NO_VOICE);
  });

  it("sends a phrase as raw PCM and reads back its text", async () => {
    const fetch = reply(200, { text: "open the file" });
    vi.stubGlobal("fetch", fetch);
    await expect(transcribePhrase(new Uint8Array([1, 2]), "en")).resolves.toBe("open the file");
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/v1\/memory\/voice\/transcribe\?language=en$/);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/octet-stream");
  });

  it("names why a phrase could not be transcribed", async () => {
    vi.stubGlobal("fetch", reply(409, { error: "not-installed" }));
    await expect(transcribePhrase(new Uint8Array(), "en")).rejects.toMatchObject({ code: "not-installed" });
    vi.stubGlobal("fetch", reply(404, {}));
    await expect(transcribePhrase(new Uint8Array(), "en")).rejects.toBeInstanceOf(VoiceError);
  });

  it("tells the model the primary language", () => {
    expect(languageCode("en-GB")).toBe("en");
    expect(languageCode("hi_IN")).toBe("hi");
    expect(languageCode("")).toBe("en");
  });
});
