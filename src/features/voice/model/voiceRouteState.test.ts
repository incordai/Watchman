// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  isVoiceDiverting,
  observeVoiceResponseHeaders,
  resetVoiceRouteForTests,
  voiceRouteSnapshot,
  waitUntilVoiceRouteReady,
} from "./voiceRouteState";

describe("voiceRouteState", () => {
  beforeEach(() => {
    resetVoiceRouteForTests({
      sleep: async () => undefined,
      stopSpeech: vi.fn(),
    });
  });

  it("updates route and resource metrics without diverting when no fallback header is present", async () => {
    const headers = new Headers({
      "x-voice-route": "vps",
      "x-ram-pct": "68",
      "x-cpu-pct": "42",
      "x-gpu-pct": "15",
    });
    observeVoiceResponseHeaders(headers);
    const snap = voiceRouteSnapshot();
    expect(snap.route).toBe("vps");
    expect(snap.metrics.ramPct).toBe(68);
    expect(snap.metrics.cpuPct).toBe(42);
    expect(snap.metrics.gpuPct).toBe(15);
    expect(snap.divert).toBeNull();
    expect(isVoiceDiverting()).toBe(false);
    await expect(waitUntilVoiceRouteReady()).resolves.toBeUndefined();
  });

  it("holds voice on vps-to-local fallback until both local STT and TTS report warm", async () => {
    let calls = 0;
    const stopSpeech = vi.fn();
    resetVoiceRouteForTests({
      sleep: async () => undefined,
      stopSpeech,
      pollLocalStatus: async () => {
        calls += 1;
        return { sttLoaded: calls >= 1, ttsLoaded: calls >= 2 };
      },
    });

    const headers = new Headers({
      "x-voice-route": "local",
      "x-voice-fallback": "vps-to-local",
      "x-voice-fallback-reason": "VPS latency spike (7.2s) - falling back to local models",
    });
    observeVoiceResponseHeaders(headers);
    expect(stopSpeech).toHaveBeenCalledTimes(1);
    expect(isVoiceDiverting()).toBe(true);
    await waitUntilVoiceRouteReady();
    expect(calls).toBe(2);
    expect(isVoiceDiverting()).toBe(false);
    expect(voiceRouteSnapshot().route).toBe("local");
  });

  it("shows transparent divert on local-to-vps switch and resumes cleanly", async () => {
    const stopSpeech = vi.fn();
    resetVoiceRouteForTests({
      sleep: async () => undefined,
      stopSpeech,
    });
    const headers = new Headers({
      "x-voice-route": "vps",
      "x-voice-fallback": "local-to-vps",
      "x-voice-fallback-reason": "High local load (RAM 78%) - diverting voice to Incord VPS",
      "x-ram-pct": "78",
    });
    observeVoiceResponseHeaders(headers);
    expect(stopSpeech).toHaveBeenCalledTimes(1);
    expect(voiceRouteSnapshot().divert?.direction).toBe("local-to-vps");
    await waitUntilVoiceRouteReady();
    expect(isVoiceDiverting()).toBe(false);
    expect(voiceRouteSnapshot().route).toBe("vps");
  });
});
