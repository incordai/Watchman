// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { greetedBefore, greetingLine } from "./voiceGreeting";
import { fullWords } from "./speakable";
import { paceFor, SHORT_LINE_SPEED } from "./engineSpeech";

/*
 * HANDS-FREE OPENS WITH ONE CLEAR GREETING (the owner, 2026-11-11: "it immediately says hi, not
 * clear, mixed up"; "I'm here is not read correctly"; "a bit slow on small phrases").
 */

afterEach(() => localStorage.clear());

describe("the greeting", () => {
  it("is hi the first time and welcome back after, with the name, then what comes next", () => {
    expect(greetingLine("Ravi", false, "code")).toBe("Hi, Ravi. Let us start the session. What is the next task?");
    expect(greetingLine("Ravi", true, "chat")).toBe("Welcome back, Ravi. Let us start our conversation.");
    expect(greetingLine("", true, "code")).toBe("Welcome back. Let us start the session. What is the next task?");
  });

  it("knows a returning owner", () => {
    expect(greetedBefore()).toBe(false);
    expect(greetedBefore()).toBe(true);
  });
});

describe("what the engine's voice is given", () => {
  it("says contractions in full by the grammar around them, and leaves a possessive alone", () => {
    expect(fullWords("Hi, I'm here.")).toBe("Hi, I am here.");
    expect(fullWords("It’s fine, let's go.")).toBe("It is fine, let us go.");
    expect(fullWords("He's gone home.")).toBe("He has gone home.");
    expect(fullWords("I'd gone already.")).toBe("I had gone already.");
    expect(fullWords("I'd go now.")).toBe("I would go now.");
    expect(fullWords("The agent's run can't start.")).toBe("The agent's run can not start.");
    expect(fullWords("No apostrophe here.")).toBe("No apostrophe here.");
  });

  it("says a short line a little slower", () => {
    expect(paceFor("Hi, I am here.")).toBe(SHORT_LINE_SPEED);
    expect(paceFor("The agent is reading through the files.")).toBe(1);
  });
});
