// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { likeness, matchVoiceCommand, NEAR_MATCH } from "./voiceCommands";

/*
 * A COMMAND SAID WITH AN ACCENT STILL RUNS (the owner, 2026-11-11: "turn off voice mode" was
 * typed into the chat; a phrase 50-60% like a command's words should run it). Only multi-word
 * commands, never approve or deny, and never a sentence much longer than the command.
 */

describe("a command heard a little off", () => {
  it("runs when it is near enough to one command's words", () => {
    expect(matchVoiceCommand("Turn of voice mode.")).toBe("end");
    expect(matchVoiceCommand("turn off the voice mode")).toBe("end");
    expect(matchVoiceCommand("end voice mod")).toBe("end");
    expect(matchVoiceCommand("stop listing")).toBe("stop");
    expect(matchVoiceCommand("go to slip")).toBe("sleep");
    expect(matchVoiceCommand("work mod")).toBe("work");
  });

  it("is the same exact match as before when the words are right", () => {
    expect(matchVoiceCommand("turn off voice mode")).toBe("end");
    expect(matchVoiceCommand("stop")).toBe("stop");
  });

  it("takes the short words: turn off ends voice mode, turn on starts listening, a letter off too", () => {
    expect(matchVoiceCommand("Turn off.")).toBe("end");
    expect(matchVoiceCommand("turn on")).toBe("start");
    expect(matchVoiceCommand("turn of")).toBe("end");
  });

  it("has several short words for each action", () => {
    expect(matchVoiceCommand("Voice off.")).toBe("end");
    expect(matchVoiceCommand("mic off")).toBe("stop");
    expect(matchVoiceCommand("Unmute.")).toBe("start");
    expect(matchVoiceCommand("go away")).toBe("sleep");
    expect(matchVoiceCommand("come here")).toBe("wake");
    expect(matchVoiceCommand("code mode")).toBe("work");
    expect(matchVoiceCommand("talk mode")).toBe("chat");
  });

  it("never runs for ordinary speech, a lone word a letter off, or an approval", () => {
    expect(matchVoiceCommand("turn off the lights in the kitchen")).toBeNull();
    expect(matchVoiceCommand("stop the server")).toBeNull();
    expect(matchVoiceCommand("shop")).toBeNull();
    expect(matchVoiceCommand("aprove it")).toBeNull();
    expect(matchVoiceCommand("deny that")).toBeNull();
    expect(matchVoiceCommand("fix the build please")).toBeNull();
  });

  it("measures likeness by edits", () => {
    expect(likeness("turn off voice mode", "turn off voice mode")).toBe(1);
    expect(likeness("turn of voice mode", "turn off voice mode")).toBeGreaterThanOrEqual(NEAR_MATCH);
    expect(likeness("make a cup of tea", "turn off voice mode")).toBeLessThan(NEAR_MATCH);
  });
});
