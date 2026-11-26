// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const speakMock = vi.fn();
const stopSpeakingMock = vi.fn();

vi.mock("../../voice/model/speech", () => ({
  speak: (...args: unknown[]) => speakMock(...args),
  stopSpeaking: () => stopSpeakingMock(),
}));

import {
  VoiceHelpPlayer,
  loadVoiceHelpIndex,
  resetVoiceHelpClipIndexCache,
} from "./voiceHelpAudio";

describe("VoiceHelpPlayer", () => {
  beforeEach(() => {
    resetVoiceHelpClipIndexCache();
    speakMock.mockClear();
    stopSpeakingMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("retries loading index.json after a failed fetch instead of caching null forever", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          voice: "af_heart",
          speed: 0.92,
          shared: {
            offer: { say: "Offer", file: "shared-offer.mp3", seconds: 2, hash: "11111111" },
            hello: { say: "Hello", file: "shared-hello.mp3", seconds: 5, hash: "22222222" },
            noMatch: { say: "No match", file: "shared-noMatch.mp3", seconds: 4, hash: "33333333" },
          },
          pages: [{ path: "composer", file: "pages/composer.json" }],
          asks: [{ id: "composer-summary", path: "composer", title: "Composer", asks: ["composer"] }],
        }),
      });
    vi.stubGlobal("fetch", fetchMock);

    const first = await loadVoiceHelpIndex();
    expect(first).toBeNull();

    const second = await loadVoiceHelpIndex();
    expect(second?.pages[0]?.file).toBe("pages/composer.json");
    expect(second?.asks[0]?.id).toBe("composer-summary");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  // Another file served at index.json crashed the help blob in the chat composer (`index.asks.length` of undefined).
  it("takes no index from a reply without its pages and asks, and asks again next time", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ articles: [] }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ pages: [], asks: [] }) });
    vi.stubGlobal("fetch", fetchMock);

    expect(await loadVoiceHelpIndex()).toBeNull();
    expect((await loadVoiceHelpIndex())?.asks).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("plays pre-recorded MP3 directly without ever falling back to live TTS", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 404 })),
    );

    const audio = document.createElement("audio");
    const playSpy = vi.spyOn(audio, "play").mockResolvedValue(undefined);
    const pauseSpy = vi.spyOn(audio, "pause").mockImplementation(() => undefined);
    const loadSpy = vi.spyOn(audio, "load").mockImplementation(() => undefined);

    const onLine = vi.fn();
    const onLevel = vi.fn();
    const onEnded = vi.fn();

    const player = new VoiceHelpPlayer({
      instanceId: "test-1",
      onLine,
      onLevel,
      onEnded,
    });
    player.attachAudioElement(audio);

    await player.play("composer-summary", "First sentence. Second sentence.", false);

    expect(stopSpeakingMock).toHaveBeenCalled();
    expect(speakMock).not.toHaveBeenCalled();
    expect(audio.getAttribute("src")).toBe("/voice-help/composer-summary.mp3");
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(player.isPlaying()).toBe(true);
    expect(onEnded).not.toHaveBeenCalled();

    player.dispose();
    playSpy.mockRestore();
    pauseSpy.mockRestore();
    loadSpy.mockRestore();
  });
});
