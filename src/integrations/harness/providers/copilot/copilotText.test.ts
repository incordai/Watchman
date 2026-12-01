// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Copilot's one-shot text (copilotText.ts): only the agent's message chunks are the reply. Topic: tests
import { describe, expect, it } from "vitest";
import {
  applyCopilotTextUpdate,
  copilotFailure,
  copilotTextFromUpdate,
  createCopilotTextCollector,
  finalizeCopilotText,
} from "./copilotText";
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

  // Regression for Mac duplicate chat bug (2026-11-30): Copilot wrote a full `Topic:` answer, ran a tool,
  // then wrote a second full `Topic:` answer — both were glued back-to-back into one doubled reply.
  it("keeps only the final reply when a tool call sits between two full Topic answers", () => {
    const collector = createCopilotTextCollector();
    const msg = (text: string) => ({
      sessionId: "s",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    });
    const tool = { sessionId: "s", update: { sessionUpdate: "tool_call", toolCallId: "c1", title: "bash" } };

    const deltas: string[] = [];
    const feed = (u: unknown) => {
      const d = applyCopilotTextUpdate(collector, u);
      if (d) deltas.push(d);
    };

    feed(msg("Topic: Personal profile summary\n\n"));
    feed(msg("Ravikash, I know you live in Honduras."));
    feed(tool);
    feed(msg("Topic: Personal profile summary\n\n"));
    feed(msg("Ravikash, you live in Santa Rosa de Copán, Honduras."));

    // Streaming never emits the duplicate second `Topic:` reply after the first one already streamed.
    expect(deltas.join("")).toBe("Topic: Personal profile summary\n\nRavikash, I know you live in Honduras.");
    // Final text is a single clean reply — never both answers concatenated together.
    expect(finalizeCopilotText(collector)).toBe(
      "Topic: Personal profile summary\n\nRavikash, you live in Santa Rosa de Copán, Honduras.",
    );
  });

  it("separates non-Topic preamble and post-tool continuation with a paragraph break", () => {
    const collector = createCopilotTextCollector();
    const msg = (text: string) => ({
      sessionId: "s",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    });
    const tool = { sessionId: "s", update: { sessionUpdate: "tool_call", toolCallId: "c1", title: "fetch" } };

    const deltas: string[] = [];
    for (const u of [msg("Let me check that."), tool, msg("Here is what I found.")]) {
      const d = applyCopilotTextUpdate(collector, u);
      if (d) deltas.push(d);
    }

    expect(deltas.join("")).toBe("Let me check that.\n\nHere is what I found.");
    expect(finalizeCopilotText(collector)).toBe("Let me check that.\n\nHere is what I found.");
  });
});
