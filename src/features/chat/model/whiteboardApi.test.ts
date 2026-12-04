// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { buildChatPrompt } from "./chatPrompt";
import {
  extractWhiteboardCalls,
  runWhiteboardCalls,
  shouldAutoWhiteboard,
  whiteboardApiProtocolHint,
} from "./whiteboardApi";

describe("shouldAutoWhiteboard (auto-detect drawing & teaching intent)", () => {
  it("detects drawing, diagram, plot, chart, and visual teaching requests", () => {
    for (const msg of [
      "Draw a flowchart of how OAuth2 works",
      "Can you diagram the microservices architecture?",
      "Teach me quadratic equations",
      "Explain backpropagation visually",
      "Plot y = x^2 - 4x + 3",
      "Solve 2x + 5 = 15 step by step",
      "Show me on the whiteboard how TCP handshake works",
      "Make a timeline of World War II",
      "Explain photosynthesis and the water cycle",
      "History of the Roman Empire",
      "Show me the parts of a plant cell",
      "Draw a circuit diagram for an RC low-pass filter",
      "What is the quadratic formula?",
      "can u tell me multipication farmula",
      "Give me the compound interest formula",
      "Solve 3x + 7 = 22",
      "Derivative of sin(x) * cos(x)",
    ]) {
      expect(shouldAutoWhiteboard(msg), msg).toBe(true);
    }
  });

  it("stays silent for normal conversation and plain text/code questions", () => {
    for (const msg of [
      "hi",
      "Thanks!",
      "What is the capital of Honduras?",
      "Summarize my unread emails",
      "Can you check why port 9180 is busy?",
      "Fix the TypeScript type error in chatReply.ts",
    ]) {
      expect(shouldAutoWhiteboard(msg), msg).toBe(false);
    }
  });
});

describe("extractWhiteboardCalls & runWhiteboardCalls (pure HTTP API)", () => {
  it("parses JSONL whiteboard blocks, strips whiteboard. prefix, and cleans display text", () => {
    const raw = [
      "Topic: OAuth2 Flow",
      "```whiteboard",
      '{"tool":"open_board","args":{}}',
      '{"tool":"whiteboard.draw_mermaid","args":{"code":"flowchart LR\\nA-->B","say":"Client asks server."}}',
      '{"tool":"../evil","args":{}}',
      "```",
      "Here is a quick overview of the OAuth2 authorization code flow.",
    ].join("\n");

    const { calls, cleanText } = extractWhiteboardCalls(raw);
    expect(calls).toEqual([
      { tool: "open_board", args: {} },
      { tool: "draw_mermaid", args: { code: "flowchart LR\nA-->B", say: "Client asks server." } },
    ]);
    expect(cleanText).not.toContain("```whiteboard");
    expect(cleanText).toContain("Here is a quick overview");
  });

  it("auto-prepends open_board before draw_* calls and reports failures cleanly", async () => {
    const seen: { tool: string; args: Record<string, unknown> }[] = [];
    const onTool = vi.fn();
    const res = await runWhiteboardCalls(
      [
        { tool: "draw_math", args: { latex: "2x + 3 = 7" } },
        { tool: "draw_plot", args: { fn: "2*x + 3" } },
      ],
      {
        onTool,
        executor: async (tool, args) => {
          seen.push({ tool, args });
          if (tool === "draw_plot") throw new Error("board busy");
          return { ok: true };
        },
      },
    );

    expect(seen.map((s) => s.tool)).toEqual(["open_board", "draw_math", "draw_plot"]);
    expect(res.executed).toEqual(["whiteboard.open_board", "whiteboard.draw_math"]);
    expect(res.failed).toEqual([{ tool: "whiteboard.draw_plot", error: "board busy" }]);
    expect(onTool).toHaveBeenCalledWith("whiteboard.open_board");
    expect(onTool).toHaveBeenCalledWith("whiteboard.draw_math");
  });

  it("injects auto-whiteboard HTTP protocol hint into chat prompt when autoWhiteboard is true", () => {
    const autoPrompt = buildChatPrompt({
      history: [],
      message: "Teach me mitosis",
      memory: [],
      autoWhiteboard: true,
    });
    expect(autoPrompt).toContain("<watchman_whiteboard_auto>");
    expect(autoPrompt).toContain("```whiteboard");
    expect(autoPrompt).not.toContain("<watchman_whiteboard_mode>");

    const explicitPrompt = buildChatPrompt({
      history: [],
      message: "Solve 2x + 3 = 7",
      memory: [],
      whiteboard: true,
      autoWhiteboard: true,
    });
    expect(explicitPrompt).toContain("<watchman_whiteboard_mode>");
    expect(explicitPrompt).toContain(whiteboardApiProtocolHint(true));
    expect(explicitPrompt).not.toContain("<watchman_whiteboard_auto>");
  });
});
