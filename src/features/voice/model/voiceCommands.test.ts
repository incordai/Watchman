import { describe, expect, it } from "vitest";
import { isOwnEcho, matchVoiceCommand } from "./voiceCommands";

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
  it("knows a command among the words being said is the character's own voice", () => {
    expect(isOwnEcho("Stop.", "I had to stop there. The rest is fine.")).toBe(true);
  });
  it("takes a command the character isn't saying as the owner's", () => {
    expect(isOwnEcho("Stop.", "The build is running now.")).toBe(false);
    expect(isOwnEcho("Stop.", "")).toBe(false);
  });
});
