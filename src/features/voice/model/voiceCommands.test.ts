// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { extractBtwVoicePrefix, isOwnEcho, matchVoiceCommand, voiceCommandGuide } from "./voiceCommands";

describe("matchVoiceCommand", () => {
  it.each([
    ["sleep", "sleep"],
    ["Sleep.", "sleep"],
    ["hide", "sleep"],
    ["Wake up!", "wake"],
    ["show", "wake"],
    ["Stop.", "stop"],
    ["start", "start"],
    ["Be quiet.", "quiet"],
    ["Approve.", "approve"],
    ["Don't allow.", "deny"],
    ["Chat mode.", "chat"],
    ["by the way", "chat"],
    ["Buy the way.", "chat"],
    ["BTW", "chat"],
    ["btw mode", "chat"],
    ["by the way mode", "chat"],
    ["personal mode", "chat"],
    ["Work mode", "work"],
    ["Back to work.", "work"],
    ["End voice mode.", "end"],
  ])("hears %j as %s", (text, command) => {
    expect(matchVoiceCommand(text)).toBe(command);
  });

  it.each([
    "stop the server",
    "don't stop",
    "please stop now",
    "start the build",
    "sleep for five seconds",
    "show me the file",
    "hide the sidebar",
    "let's use chat mode for this",
    "the chat mode is broken",
    "back to work on the parser",
    "allow all users",
    "",
  ])("leaves %j as ordinary speech: a command is the whole utterance", (text) => {
    expect(matchVoiceCommand(text)).toBeNull();
  });
});

describe("isOwnEcho", () => {
  it.each(["bye", "Bye!", "Goodbye.", "good bye", "bye bye", "See you later."])("hears %j as goodbye", (text) => {
    expect(matchVoiceCommand(text)).toBe("bye");
  });

  it.each(["say goodbye to the old api", "bye the way, fix this", "see you fixed it"])(
    "leaves %j for the agent: goodbye is the whole utterance",
    (text) => {
      expect(matchVoiceCommand(text)).toBeNull();
    },
  );

  it("lists every command in the popup's guide, with phrases that really work", () => {
    const guide = voiceCommandGuide();
    expect(guide.map((row) => row.command).sort()).toEqual(
      ["approve", "bye", "chat", "dance", "deny", "end", "quiet", "sleep", "start", "stop", "wake", "work"].sort(),
    );
    expect(matchVoiceCommand("dance entertainment")).toBe("dance");
    expect(matchVoiceCommand("Dance mode.")).toBe("dance");
    expect(matchVoiceCommand("dance")).toBe("dance");
    expect(matchVoiceCommand("stop dancing")).toBe("quiet");
    expect(matchVoiceCommand("stop music")).toBe("quiet");
    for (const row of guide) {
      expect(row.does).not.toBe("");
      expect(row.say.length).toBeGreaterThan(0);
      for (const phrase of row.say) expect(matchVoiceCommand(phrase)).toBe(row.command);
    }
  });

  it("knows a command among the words being said is the character's own voice", () => {
    expect(isOwnEcho("Stop.", "I had to stop there. The rest is fine.")).toBe(true);
  });
  it("takes a command the character isn't saying as the owner's", () => {
    expect(isOwnEcho("Stop.", "The build is running now.")).toBe(false);
    expect(isOwnEcho("Stop.", "")).toBe(false);
  });

  it("extracts inline 'by the way' / 'btw' prefixes for one-shot /btw routing without triggering standalone mode switch", () => {
    expect(extractBtwVoicePrefix("by the way tell me what this file does")).toEqual({
      question: "tell me what this file does",
    });
    expect(extractBtwVoicePrefix("Buy the way, tell me that")).toEqual({
      question: "tell me that",
    });
    expect(extractBtwVoicePrefix("BTW what port is the server on?")).toEqual({
      question: "what port is the server on?",
    });
    expect(extractBtwVoicePrefix("Oh by the way, check the git log")).toEqual({
      question: "check the git log",
    });
    expect(extractBtwVoicePrefix("bye the way, fix this")).toEqual({
      question: "fix this",
    });
    expect(matchVoiceCommand("by the way tell me that")).toBeNull();
    expect(matchVoiceCommand("buy the way tell me that")).toBeNull();
    expect(matchVoiceCommand("btw hi")).toBeNull();
    // Standalone phrases remain whole-utterance chat/btw mode commands
    expect(extractBtwVoicePrefix("by the way")).toBeNull();
    expect(extractBtwVoicePrefix("btw mode")).toBeNull();
    expect(extractBtwVoicePrefix("by the way mode")).toBeNull();
  });
});
