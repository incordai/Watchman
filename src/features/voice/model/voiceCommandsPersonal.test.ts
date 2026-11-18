// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  VOICE_COMMANDS,
  builtinPhrases,
  commandKeepWords,
  isOwnEcho,
  matchVoiceCommand,
  matchVoiceCommandSource,
  personalApprovalEcho,
  type PersonalPhrases,
} from "./voiceCommands";

const taught: PersonalPhrases = {
  sleep: [{ phrase: "slip" }, { phrase: "sleeping" }],
  stop: [{ phrase: "stap" }],
  approve: [{ phrase: "a prove", confirmed: true }, { phrase: "approoove" }],
  deny: [{ phrase: "denai" }],
};

describe("the engine's keep words for commands", () => {
  // The owner, 2026-11-17: voice commands must always work, so every phrase that runs one is named
  // to the engine as a word not to drop as noise. Fails if a built-in or taught phrase is missing,
  // or an approval phrase the owner never confirmed is named.
  it("names every built-in phrase and each taught one, approve and deny only when confirmed", () => {
    const words = commandKeepWords(taught);
    for (const command of VOICE_COMMANDS) {
      for (const phrase of builtinPhrases(command)) expect(words, phrase).toContain(phrase);
    }
    expect(words).toEqual(expect.arrayContaining(["slip", "sleeping", "stap", "a prove"]));
    expect(words).not.toContain("approoove");
    expect(words).not.toContain("denai");
    expect(new Set(words).size).toBe(words.length);
    expect(commandKeepWords({ sleep: [{ phrase: "Go to SLEEP." }] }).filter((w) => w === "go to sleep")).toHaveLength(1);
  });
});

describe("matching with the owner's taught phrases", () => {
  it("hears a taught phrase as its command, whole", () => {
    expect(matchVoiceCommand("Slip.", taught)).toBe("sleep");
    expect(matchVoiceCommand("Stap!", taught)).toBe("stop");
    expect(matchVoiceCommandSource("sleeping", taught)).toEqual({ command: "sleep", source: "personal" });
  });

  it("keeps built-in phrases first, and the way they were matched", () => {
    expect(matchVoiceCommandSource("sleep", taught)).toEqual({ command: "sleep", source: "builtin" });
    // A taught phrase can never take over a built-in one.
    const hijack: PersonalPhrases = { quiet: [{ phrase: "stop" }] };
    expect(matchVoiceCommand("stop", hijack)).toBe("stop");
  });

  it("does not match loosely: a taught phrase must be the whole utterance", () => {
    expect(matchVoiceCommand("slip the file", taught)).toBeNull();
    expect(matchVoiceCommand("please slip", taught)).toBeNull();
    expect(matchVoiceCommand("slipp", taught)).toBeNull();
    expect(matchVoiceCommand("slp", taught)).toBeNull();
    expect(matchVoiceCommand("", taught)).toBeNull();
  });

  it("matches only the built-in phrases when nothing is taught", () => {
    expect(matchVoiceCommand("slip")).toBeNull();
    expect(matchVoiceCommand("slip", {})).toBeNull();
    expect(matchVoiceCommand("sleep")).toBe("sleep");
  });

  it("never lets approve or deny match through a phrase the owner did not confirm", () => {
    expect(matchVoiceCommand("approoove", taught)).toBeNull();
    expect(matchVoiceCommand("denai", taught)).toBeNull();
    expect(matchVoiceCommand("a prove", taught)).toBe("approve");
  });

  it("counts a phrase taught for two commands as neither", () => {
    const both: PersonalPhrases = { sleep: [{ phrase: "slip" }], wake: [{ phrase: "slip" }] };
    expect(matchVoiceCommand("slip", both)).toBeNull();
  });

  it("repeats an approval back only when a taught phrase answered it", () => {
    expect(personalApprovalEcho("approve", "a prove", taught)).toMatch(/approved/i);
    expect(personalApprovalEcho("approve", "Approve it", taught)).toBeNull();
    expect(personalApprovalEcho("sleep", "slip", taught)).toBeNull();
    expect(personalApprovalEcho("deny", "denai", taught)).toBeNull(); // not confirmed: it never matched
    expect(personalApprovalEcho("deny", "denai", { deny: [{ phrase: "denai", confirmed: true }] })).toMatch(/denied/i);
  });

  it("still lets the echo check hold back the character's own voice", () => {
    expect(matchVoiceCommand("slip", taught)).toBe("sleep");
    expect(isOwnEcho("Slip.", "I will slip away now. Say wake when you need me.")).toBe(true);
    expect(isOwnEcho("Slip.", "The build is running.")).toBe(false);
  });
});
