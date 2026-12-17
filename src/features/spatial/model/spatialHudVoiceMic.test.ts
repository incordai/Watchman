// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { startSpatialHudVoiceMic } from "./spatialHudVoiceMic";

function makeVoicedPhrase(ms = 400, silenceAfterMs = 600): Float32Array {
  const sr = 16_000;
  const voicedN = Math.round((sr * ms) / 1000);
  const silN = Math.round((sr * silenceAfterMs) / 1000);
  const out = new Float32Array(voicedN + silN);
  for (let i = 0; i < voicedN; i++) {
    out[i] = 0.25 * Math.sin((2 * Math.PI * 190 * i) / sr);
  }
  return out;
}

describe("spatialHudVoiceMic — direct microphone listener for standalone Air-HUD", () => {
  it("captures voiced speech directly inside the visible overlay and routes commands cleanly", async () => {
    let feedSamples: ((samples: Float32Array) => void) | null = null;
    const stopCapture = vi.fn();
    const handleTour = vi.fn(async () => ({ handled: false }));
    const handleHud = vi.fn(async (text: string) => ({
      handled: text.toLowerCase().includes("projects"),
      summary: "Opened Projects",
    }));

    const stop = startSpatialHudVoiceMic({
      openMic: async (cb) => {
        feedSamples = cb;
        return { stop: stopCapture };
      },
      denoise: async (pcm) => ({ pcm, denoised: false }),
      transcribe: async () => "Projects",
      handleTour,
      handleHud,
      speakingNow: () => false,
    });

    // Wait for async openMic promise to resolve
    await Promise.resolve();
    expect(feedSamples).not.toBeNull();

    feedSamples!(makeVoicedPhrase(400, 600));
    await new Promise((r) => setTimeout(r, 30));

    expect(handleTour).toHaveBeenCalledWith("Projects");
    expect(handleHud).toHaveBeenCalledWith("Projects");

    stop();
    expect(stopCapture).toHaveBeenCalledTimes(1);
  });

  it("ignores mic samples while TTS is actively speaking to prevent self-triggering", async () => {
    let feedSamples: ((samples: Float32Array) => void) | null = null;
    const transcribe = vi.fn(async () => "Close menu");

    const stop = startSpatialHudVoiceMic({
      openMic: async (cb) => {
        feedSamples = cb;
        return { stop: vi.fn() };
      },
      denoise: async (pcm) => ({ pcm, denoised: false }),
      transcribe,
      speakingNow: () => true,
    });

    await Promise.resolve();
    feedSamples!(makeVoicedPhrase(400, 600));
    await new Promise((r) => setTimeout(r, 30));

    expect(transcribe).not.toHaveBeenCalled();
    stop();
  });
});
