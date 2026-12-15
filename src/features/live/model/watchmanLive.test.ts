// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildWatchmanLiveEmbedUrl,
  parseLiveShareUrl,
  resolveMoqRoomName,
  teamLiveRoomId,
  teamLiveShareUrl,
  umaLiveRoomId,
  umaLiveShareUrl,
} from "./liveLinks";
import { buildRecordingFilename, formatRecordingDuration } from "./meetingRecorder";
import {
  buildDecodedMeetingReport,
  encodeWav16BitMono,
  ingestMeetingReportIntoInmem,
  recordUmaLiveVisualObservation,
  resampleMonoPcm,
  transcribeWavChunkWithInmem,
} from "./umaMeetingDecoder";
import { canStartLiveSession, missingRequiredLivePermissions } from "./livePermissions";
import { applyHangDeformation, createJellyDeform, impulseJellyDrag, isJellyActive, stepJellyDeform } from "./hangJellyPhysics";
import { FrameChunker } from "./liveMoqAudio";
import {
  captureUmaLiveVisionFrames,
  hasLiveDecodedAudioSource,
  isUmaLiveActive,
  isUmaLiveMicOn,
  openUmaLiveDecodedAudio,
  readUmaLiveMicLevel,
  registerChatVoiceControls,
  registerLiveDecodedAudioCapture,
  registerLiveVisionProvider,
  resetUmaLiveVoiceBridgeForTests,
  startUmaLiveVoice,
  stopUmaLiveVoice,
  toggleUmaLiveMic,
} from "./umaLiveVoiceBridge";

describe("Watchman Live room & share links", () => {
  it("uses teamId directly as the room slug and shareable join URL", () => {
    expect(teamLiveRoomId("team_Alpha 42")).toBe("team-team_alpha-42");
    const url = teamLiveShareUrl("team-prod-9", "https://live.incord.ai");
    expect(url).toBe("https://live.incord.ai/team/team-prod-9");
    expect(parseLiveShareUrl(url)).toEqual({ mode: "team", roomSlug: "team-prod-9" });
  });

  it("builds Uma live room IDs and auto-join embed URLs with inmem origin", () => {
    expect(umaLiveRoomId("chat_123")).toBe("uma-chat_123");
    const embed = buildWatchmanLiveEmbedUrl({
      mode: "uma",
      roomSlug: "chat_123",
      inmemOrigin: "http://127.0.0.1:18789",
      origin: "https://live.incord.ai",
    });
    expect(embed).toBe(
      "https://live.incord.ai/uma/chat_123?autojoin=1&embed=1&inmem=http%3A%2F%2F127.0.0.1%3A18789",
    );
    expect(parseLiveShareUrl(embed)).toEqual({ mode: "uma", roomSlug: "chat_123" });
  });

  it("matches live.incord.ai canonical MoQ room names for Uma and Team links", () => {
    const share = umaLiveShareUrl("uma-wchat-9cf84724-9701-487c-a946-f951f01e53a3", "https://live.incord.ai");
    expect(share).toBe("https://live.incord.ai/uma/wchat-9cf84724-9701-487c-a946-f951f01e53a3");
    expect(resolveMoqRoomName("uma", "uma-wchat-9cf84724-9701-487c-a946-f951f01e53a3")).toBe(
      "uma-wchat-9cf84724-9701-487c-a946-f951f01e53a3",
    );
    expect(resolveMoqRoomName("uma", "wchat-9cf84724-9701-487c-a946-f951f01e53a3")).toBe(
      "uma-wchat-9cf84724-9701-487c-a946-f951f01e53a3",
    );
    expect(resolveMoqRoomName("team", "alpha-squad")).toBe("team-alpha-squad");
  });
});

describe("Meeting recording helpers", () => {
  it("formats recording durations cleanly", () => {
    expect(formatRecordingDuration(0)).toBe("00:00");
    expect(formatRecordingDuration(65_000)).toBe("01:05");
    expect(formatRecordingDuration(3_661_000)).toBe("01:01:01");
  });

  it("builds safe sortable filenames for team and uma recordings", () => {
    const stamp = Date.UTC(2026, 11, 15, 12, 30, 5);
    expect(buildRecordingFilename("Team Alpha/1", "team", stamp)).toBe(
      "watchman-team-team-alpha-1-2026-12-15T12-30-05.webm",
    );
    expect(buildRecordingFilename("personal", "uma", stamp)).toBe(
      "watchman-uma-personal-2026-12-15T12-30-05.webm",
    );
  });
});

describe("Uma meeting audio decoder & memory ingestion", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("resamples 48 kHz PCM to 16 kHz and writes a valid 16-bit mono RIFF WAV header", () => {
    const samples48k = new Float32Array(4800);
    for (let i = 0; i < samples48k.length; i++) {
      samples48k[i] = Math.sin((i / 48000) * Math.PI * 2 * 440) * 0.5;
    }
    const pcm16k = resampleMonoPcm(samples48k, 48_000, 16_000);
    expect(pcm16k.length).toBe(1600);

    const wav = encodeWav16BitMono(pcm16k, 16_000);
    const view = new DataView(wav);
    const ascii = (start: number, len: number) =>
      Array.from({ length: len }, (_, i) => String.fromCharCode(view.getUint8(start + i))).join("");

    expect(ascii(0, 4)).toBe("RIFF");
    expect(ascii(8, 4)).toBe("WAVE");
    expect(ascii(12, 4)).toBe("fmt ");
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(34, true)).toBe(16); // 16-bit
    expect(ascii(36, 4)).toBe("data");
    expect(view.getUint32(40, true)).toBe(1600 * 2);
  });

  it("extracts topics, action items, decisions, and speaker transcript and ingests into Inmem", async () => {
    const report = buildDecodedMeetingReport(
      [
        {
          startSec: 12,
          endSec: 28,
          speaker: "Ravikash",
          text: "We need to deploy the MoQ relay on the VPS and fix the team invite link.",
        },
        {
          startSec: 30,
          endSec: 45,
          speaker: "Uma",
          text: "Agreed, we decided to use teamId as the live share link and save recordings locally.",
        },
      ],
      {
        roomId: "team-core",
        mode: "team",
        recordedAt: 1797337800000,
        durationMs: 120_000,
        speakers: ["Ravikash", "Uma"],
      },
    );

    expect(report.speakers).toEqual(["Ravikash", "Uma"]);
    expect(report.transcript).toContain("[00:12] Ravikash:");
    expect(report.transcript).toContain("[00:30] Uma:");
    expect(report.actionItems.length).toBeGreaterThan(0);
    expect(report.decisions.length).toBeGreaterThan(0);
    expect(report.topics.length).toBeGreaterThan(0);

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await ingestMeetingReportIntoInmem(report, "http://127.0.0.1:18789");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("http://127.0.0.1:18789/v1/memory/dna/ai/kb/ingest");
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe("http://127.0.0.1:18789/v1/memory/dna/ai/refine");
  });

  it("posts 16 kHz WAV chunks to inmem's /v1/memory/stt/transcribe route", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ text: "Deploy live room to phone" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const wav = new Blob([encodeWav16BitMono(new Float32Array(160), 16_000)], { type: "audio/wav" });
    const text = await transcribeWavChunkWithInmem(wav, "http://127.0.0.1:18789");
    expect(text).toBe("Deploy live room to phone");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("http://127.0.0.1:18789/v1/memory/stt/transcribe");
  });
});

describe("Live pre-start permissions gate (Accessibility + Screen Recording)", () => {
  it("blocks Live when either Accessibility or Screen Recording is not granted", () => {
    const missingScreen = [
      { kind: "accessibility" as const, state: "granted" as const, next: "none" as const, note: null },
      { kind: "screen_recording" as const, state: "denied" as const, next: "open_settings" as const, note: null },
      { kind: "camera" as const, state: "granted" as const, next: "none" as const, note: null },
    ];
    expect(canStartLiveSession(missingScreen)).toBe(false);
    expect(missingRequiredLivePermissions(missingScreen).map((e) => e.kind)).toEqual(["screen_recording"]);

    const missingAccessibility = [
      { kind: "accessibility" as const, state: "not_determined" as const, next: "prompt" as const, note: null },
      { kind: "screen_recording" as const, state: "granted" as const, next: "none" as const, note: null },
    ];
    expect(canStartLiveSession(missingAccessibility)).toBe(false);
    expect(missingRequiredLivePermissions(missingAccessibility).map((e) => e.kind)).toEqual(["accessibility"]);
  });

  it("allows Live only once both Accessibility and Screen Recording are granted (or not_needed on Windows)", () => {
    expect(
      canStartLiveSession([
        { kind: "accessibility", state: "granted", next: "none", note: null },
        { kind: "screen_recording", state: "granted", next: "none", note: null },
      ]),
    ).toBe(true);
    expect(
      canStartLiveSession([
        { kind: "accessibility", state: "not_needed", next: "none", note: null },
        { kind: "screen_recording", state: "not_needed", next: "none", note: null },
      ]),
    ).toBe(true);
  });
});

describe("Uma Live single-Uma & auto-listening voice bridge", () => {
  afterEach(() => {
    resetUmaLiveVoiceBridgeForTests();
  });

  it("auto-starts hands-free Uma voice on Live open, suppresses duplicate VRM, shares one mic, and ends on close", () => {
    let voiceActive = false;
    let muted = false;
    const open = vi.fn(() => {
      voiceActive = true;
      muted = false;
    });
    const end = vi.fn(() => {
      voiceActive = false;
    });
    const toggleMute = vi.fn(() => {
      muted = !muted;
    });

    registerChatVoiceControls({
      open,
      end,
      toggleMute,
      isMuted: () => muted,
      isVoiceActive: () => voiceActive,
      micLevel: () => 0.42,
    });

    expect(isUmaLiveActive()).toBe(false);
    startUmaLiveVoice();
    expect(isUmaLiveActive()).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    expect(isUmaLiveMicOn()).toBe(true);
    expect(readUmaLiveMicLevel()).toBe(0.42);

    toggleUmaLiveMic();
    expect(toggleMute).toHaveBeenCalledTimes(1);
    expect(isUmaLiveMicOn()).toBe(false);

    stopUmaLiveVoice();
    expect(isUmaLiveActive()).toBe(false);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it("captures live open-window and camera frames immediately during Uma Live without requiring recording", async () => {
    registerLiveVisionProvider(async () => ({
      frames: [
        { name: "live-open-window.jpg", mimeType: "image/jpeg", data: "AAAA", label: "Google Chrome — YouTube" },
      ],
      activeWindowLabel: "Google Chrome — YouTube",
      openWindowsSummary: "Google Chrome — YouTube · Visual Studio Code",
    }));

    // Closed -> returns null
    await expect(captureUmaLiveVisionFrames()).resolves.toBeNull();

    // Open Uma Live -> returns live window snapshot immediately with zero recording!
    startUmaLiveVoice();
    const snap = await captureUmaLiveVisionFrames();
    expect(snap?.activeWindowLabel).toBe("Google Chrome — YouTube");
    expect(snap?.frames).toHaveLength(1);
    expect(snap?.frames[0]?.data).toBe("AAAA");

    stopUmaLiveVoice();
    await expect(captureUmaLiveVisionFrames()).resolves.toBeNull();
  });

  it("routes Uma Live voice through the hang.live / MoQ decoded audio tap instead of direct raw mic", async () => {
    const received: Float32Array[] = [];
    let stopped = false;

    expect(hasLiveDecodedAudioSource()).toBe(false);
    registerLiveDecodedAudioCapture(async (onSamples) => {
      onSamples(new Float32Array([0.1, 0.2, 0.3]));
      return {
        stop() {
          stopped = true;
        },
      };
    });

    expect(hasLiveDecodedAudioSource()).toBe(true);
    const capture = await openUmaLiveDecodedAudio((samples) => received.push(samples));
    expect(received).toHaveLength(1);
    expect(Array.from(received[0]!)).toEqual([0.10000000149011612, 0.20000000298023224, 0.30000001192092896]);
    capture.stop();
    expect(stopped).toBe(true);
  });

  it("chunks arbitrary WebAudio worklet PCM blocks into exact 20ms Opus MoQ frames", () => {
    const chunker = new FrameChunker(960);
    const frames: Float32Array[] = [];
    // Push 128-sample WebAudio render quanta (16 * 128 = 2048 -> two full 960-sample Opus frames + 128 remainder)
    for (let i = 0; i < 16; i++) {
      const quantum = new Float32Array(128).fill(i + 1);
      chunker.push(quantum, (frame) => frames.push(frame));
    }
    expect(frames).toHaveLength(2);
    expect(frames[0]!.length).toBe(960);
    expect(frames[1]!.length).toBe(960);
  });

  it("saves Uma Live camera appearance & outfit observations to Agent DNA and AI KB for normal chat recall", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );

    await recordUmaLiveVisualObservation({
      userText: "How do I look today?",
      umaReply: "You are wearing a clean black hoodie and glasses at your desk, looking sharp!",
      hasCamera: true,
      inmemOrigin: "http://127.0.0.1:9180",
    });

    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe("http://127.0.0.1:9180/v1/memory/dna/ai/refine");
    expect(calls[0]!.body.category).toBe("topic:live_session");
    expect(calls[0]!.body.key).toBe("live_camera_appearance_and_outfit");
    expect(String(calls[0]!.body.value)).toContain("black hoodie");

    expect(calls[1]!.url).toBe("http://127.0.0.1:9180/v1/memory/dna/ai/kb/ingest");
    expect(calls[1]!.body.tags).toEqual(expect.arrayContaining(["uma_live", "live_camera", "appearance", "outfit"]));
  });

  it("applies hang.live jelly deformation on drag and oscillates back to rest on release", () => {
    const deform = createJellyDeform();
    expect(isJellyActive(deform)).toBe(false);

    impulseJellyDrag(deform, 24, -12, 0.25, 0.25);
    expect(isJellyActive(deform)).toBe(true);

    const nearGrab = applyHangDeformation(0.25, 0.25, 300, 220, deform);
    const farCorner = applyHangDeformation(1.0, 1.0, 300, 220, deform);
    // Grab point pulls forward (+x) while far corner lags behind (-x), producing elastic jelly bend!
    expect(nearGrab.x).toBeGreaterThan(0.25 * 300);
    expect(farCorner.x).toBeLessThan(1.0 * 300);

    for (let i = 0; i < 60; i++) stepJellyDeform(deform, false);
    expect(isJellyActive(deform)).toBe(false);
  });
});
