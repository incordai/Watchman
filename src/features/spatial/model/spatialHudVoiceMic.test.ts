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

  it("supports instant barge-in while TTS is speaking ('stop', 'go back') while dropping speaker echo", async () => {
    let feedSamples: ((samples: Float32Array) => void) | null = null;
    const stopSpeech = vi.fn();
    const handleHud = vi.fn(async () => ({ handled: true, summary: "Stopped" }));

    // Case 1: Speaker echo while TTS is talking -> dropped cleanly, does NOT interrupt or trigger command
    const stopEcho = startSpatialHudVoiceMic({
      openMic: async (cb) => {
        feedSamples = cb;
        return { stop: vi.fn() };
      },
      denoise: async (pcm) => ({ pcm, denoised: false }),
      transcribe: async () => "Options are create post",
      speakingNow: () => true,
      stopSpeech,
      isEcho: () => true,
      handleTour: async () => ({ handled: false }),
      handleHud,
    });

    await Promise.resolve();
    feedSamples!(makeVoicedPhrase(400, 600));
    await new Promise((r) => setTimeout(r, 30));
    expect(stopSpeech).not.toHaveBeenCalled();
    expect(handleHud).not.toHaveBeenCalled();
    stopEcho();

    // Case 2: Real user barge-in ("Next." / "Stop.") while TTS is talking — EVEN when isEcho would
    // match the word inside Uma's own prompt ("Say yes, no for next, or pass") — cuts off TTS immediately!
    const stopBarge = startSpatialHudVoiceMic({
      openMic: async (cb) => {
        feedSamples = cb;
        return { stop: vi.fn() };
      },
      denoise: async (pcm) => ({ pcm, denoised: false }),
      transcribe: async () => "Next.",
      speakingNow: () => true,
      stopSpeech,
      isEcho: () => true,
      handleTour: async () => ({ handled: false }),
      handleHud,
    });

    await Promise.resolve();
    // Feed voiced speech chunk FOLLOWED by separate silent chunk (verifies silence frames are NEVER dropped during TTS!)
    feedSamples!(makeVoicedPhrase(300, 0));
    feedSamples!(new Float32Array(Math.round((16_000 * 450) / 1000)));
    await new Promise((r) => setTimeout(r, 30));
    expect(stopSpeech).toHaveBeenCalledTimes(1);
    expect(handleHud).toHaveBeenCalledWith("Next.");
    stopBarge();

    // Case 3: Uma's own spoken prompt ("Say yes, no for next, or pass to exit") echoing "Yes."
    // while TTS is talking MUST be dropped as echo and NEVER self-confirm a sub-menu!
    const stopSpeechYes = vi.fn();
    const handleHudYes = vi.fn(async () => ({ handled: true, summary: "Selected Open Workspace" }));
    const stopYesEcho = startSpatialHudVoiceMic({
      openMic: async (cb) => {
        feedSamples = cb;
        return { stop: vi.fn() };
      },
      denoise: async (pcm) => ({ pcm, denoised: false }),
      transcribe: async () => "Yes.",
      speakingNow: () => true,
      stopSpeech: stopSpeechYes,
      isEcho: () => true,
      handleTour: async () => ({ handled: false }),
      handleHud: handleHudYes,
    });

    await Promise.resolve();
    feedSamples!(makeVoicedPhrase(300, 500));
    await new Promise((r) => setTimeout(r, 30));
    expect(stopSpeechYes).not.toHaveBeenCalled();
    expect(handleHudYes).not.toHaveBeenCalled();
    stopYesEcho();

    // Case 4: Ambient noise / speaker bleed transcribed as "Yeah." while Uma is still speaking
    // MUST be dropped (even when isEcho returns false) so Uma ALWAYS finishes explaining options!
    const stopSpeechYeah = vi.fn();
    const handleHudYeah = vi.fn(async () => ({ handled: true, summary: "Selected Open Workspace" }));
    const stopYeahBleed = startSpatialHudVoiceMic({
      openMic: async (cb) => {
        feedSamples = cb;
        return { stop: vi.fn() };
      },
      denoise: async (pcm) => ({ pcm, denoised: false }),
      transcribe: async () => "Yeah.",
      speakingNow: () => true,
      stopSpeech: stopSpeechYeah,
      isEcho: () => false,
      handleTour: async () => ({ handled: false }),
      handleHud: handleHudYeah,
    });

    await Promise.resolve();
    feedSamples!(makeVoicedPhrase(300, 500));
    await new Promise((r) => setTimeout(r, 30));
    expect(stopSpeechYeah).not.toHaveBeenCalled();
    expect(handleHudYeah).not.toHaveBeenCalled();
    stopYeahBleed();
  });
});
