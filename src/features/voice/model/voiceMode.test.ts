// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { DANCE_STATUS, VOICE_COLOURS, voiceColours, voiceModeView, type VoiceModeInputs } from "./voiceMode";

const calm: VoiceModeInputs = {
  muted: false,
  dictation: "listening",
  busy: false,
  preparing: false,
  speaking: false,
  interrupted: false,
  error: null,
};

describe("voiceModeView", () => {
  it("listens by default, and says so when muted", () => {
    expect(voiceModeView(calm)).toEqual({ state: "idle", status: "Listening" });
    expect(voiceModeView({ ...calm, muted: true, dictation: "idle" })).toEqual({ state: "idle", status: "Muted" });
  });

  it("follows the conversation: writing what was said, thinking, getting the answer ready, speaking", () => {
    expect(voiceModeView({ ...calm, dictation: "transcribing" }).state).toBe("writing");
    expect(voiceModeView({ ...calm, busy: true }).state).toBe("thinking");
    expect(voiceModeView({ ...calm, preparing: true }).state).toBe("thinking");
    expect(voiceModeView({ ...calm, busy: true, speaking: true }).state).toBe("running");
  });

  it("puts a failure and an interruption above everything else, and shows dance mode when active", () => {
    expect(voiceModeView({ ...calm, speaking: true, error: "No microphone" })).toEqual({
      state: "blocked",
      status: "Couldn't listen",
    });
    expect(voiceModeView({ ...calm, speaking: true, interrupted: true })).toEqual({
      state: "blocked",
      status: "Stopped",
    });
    expect(voiceModeView({ ...calm, dancing: true })).toEqual({
      state: "running",
      status: DANCE_STATUS,
    });
  });
});

describe("voiceColours", () => {
  const colourOf = (input: Partial<VoiceModeInputs>) => {
    const full = { ...calm, ...input };
    return voiceColours(voiceModeView(full).state, full.muted);
  };

  it("is green while listening, blue while thinking, orange while speaking", () => {
    expect(colourOf({})).toBe(VOICE_COLOURS.listening);
    expect(colourOf({ busy: true })).toBe(VOICE_COLOURS.thinking);
    expect(colourOf({ preparing: true })).toBe(VOICE_COLOURS.thinking);
    expect(colourOf({ dictation: "transcribing" })).toBe(VOICE_COLOURS.thinking);
    expect(colourOf({ busy: true, speaking: true })).toBe(VOICE_COLOURS.speaking);
  });

  it("is grey when muted and red when listening failed", () => {
    expect(colourOf({ muted: true, dictation: "idle" })).toBe(VOICE_COLOURS.muted);
    expect(colourOf({ error: "No microphone" })).toBe(VOICE_COLOURS.failed);
  });
});
