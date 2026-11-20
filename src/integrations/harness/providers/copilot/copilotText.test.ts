// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Copilot's one-shot text (copilotText.ts): only the agent's message chunks are the reply. Topic: tests
import { describe, expect, it } from "vitest";
import { copilotFailure, copilotTextFromUpdate } from "./copilotText";
import { canRunHarnessTextPrompt } from "../../core/registry";
import { ensureCopilotRegistered } from "./copilotAdapter";
import { TEXT_HARNESSES } from "../../core/textHarness";

describe("Copilot's text prompt", () => {
  it("takes the reply from agent message chunks and nothing else", () => {
    const chunk = (text: string, kind = "agent_message_chunk") => ({ sessionId: "s", update: { sessionUpdate: kind, content: { type: "text", text } } });
    expect(copilotTextFromUpdate(chunk("Hello"))).toBe("Hello");
    expect(copilotTextFromUpdate(chunk("thinking", "agent_thought_chunk"))).toBe("");
    expect(copilotTextFromUpdate(chunk("ls", "tool_call"))).toBe("");
    expect(copilotTextFromUpdate({ update: { sessionUpdate: "agent_message_chunk", content: [{ text: "a" }, { text: "b" }] } })).toBe("ab");
    expect(copilotTextFromUpdate(null)).toBe("");
  });

  // Copilot sends its own failure as the reply's text (measured on Copilot CLI 1.0.114): never taken as an answer.
  it("tells Copilot's failure from a reply", () => {
    expect(copilotFailure('Error: Execution failed: Model "mai-code-2-flash" is not available.')).toBe(
      'Model "mai-code-2-flash" is not available.',
    );
    expect(copilotFailure("COPILOT TEXT OK")).toBeNull();
    expect(copilotFailure("The error was in line 3: Execution failed earlier.")).toBeNull();
  });

  // The owner, 2026-11-20: Copilot everywhere Claude is, research and background text included.
  it("is registered as a text runner and is one of the background text agents", () => {
    ensureCopilotRegistered();
    expect(canRunHarnessTextPrompt("copilot")).toBe(true);
    expect(TEXT_HARNESSES).toContain("copilot");
  });
});
