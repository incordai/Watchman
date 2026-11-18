// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The Chat page's prompt carries the Whiteboard mode block when the chat has the mode on, and only then.
import { describe, expect, it } from "vitest";
import { buildChatPrompt } from "./chatPrompt";
import { whiteboardModeInstructions } from "../../whiteboard/model/whiteboardMode";

describe("a Chat page reply in Whiteboard mode", () => {
  it("gets the same Whiteboard mode block a project chat gets, before the user's message", () => {
    const prompt = buildChatPrompt({ history: [], message: "Solve 2x + 3 = 7", memory: [], whiteboard: true });
    expect(prompt).toContain(whiteboardModeInstructions());
    expect(prompt.indexOf(whiteboardModeInstructions())).toBeLessThan(prompt.indexOf("User: Solve 2x + 3 = 7"));
  });

  it("gets none without it", () => {
    expect(buildChatPrompt({ history: [], message: "Hi", memory: [] })).not.toContain("watchman_whiteboard_mode");
  });
});
