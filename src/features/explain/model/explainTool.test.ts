// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { EXPLAIN_LIMITS, explainField, explainFromTool, isExplainTool } from "./explainTool";

/*
 * THE EXPLAIN TOOL, AS EACH AGENT NAMES IT (the owner, 2026-11-17: agents explain with a spoken dot-art deck in
 * the chat; the agent only writes the sentences). The engine's `memory` MCP server serves `explain` to every
 * agent; each CLI names a call to it its own way, and the card reads the sentences from the call's input.
 */
describe("the explain tool's calls", () => {
  const input = { sentences: ["The engine keeps your notes.", "Each agent reads them first."], title: "Memory" };

  // Fails if a call from one of the agents is not recognised as the explain tool.
  it.each([
    ["Claude Code", "mcp__memory__explain"],
    ["Codex", "memory:explain"],
    ["OpenCode", "memory_explain"],
    ["agy", "memory/explain"],
    ["agy, named by the tool alone", "explain"],
  ])("recognises %s's name for it", (_agent, name) => {
    expect(isExplainTool(name)).toBe(true);
    expect(explainFromTool(name, input)).toEqual({ sentences: input.sentences, title: "Memory" });
  });

  // Fails if another server's tool that happens to end in "explain", or another memory tool, is taken for it.
  it("leaves every other tool alone", () => {
    for (const name of ["mcp__other__explain", "memory:context", "Bash", "explain_code", "mcp__memory__explainer"]) {
      expect(isExplainTool(name)).toBe(false);
      expect(explainFromTool(name, input)).toBeUndefined();
    }
  });

  // Fails if a call made through the engine's `incord_call` bridge is missed.
  it("reads a call made through incord_call", () => {
    expect(explainFromTool("mcp__memory__incord_call", { name: "explain", arguments: input })).toEqual({
      sentences: input.sentences,
      title: "Memory",
    });
    expect(explainFromTool("mcp__memory__incord_call", { name: "context", arguments: input })).toBeUndefined();
  });

  // Fails if an input still being typed (or one given as one block of text) breaks the card, or one past the
  // limits is shown whole.
  it("reads the sentences however they come, within the limits", () => {
    expect(explainFromTool("memory:explain", '{"sentences":["One.","Two."]}')).toEqual({ sentences: ["One.", "Two."] });
    expect(explainFromTool("memory:explain", { sentences: "One.\n\n Two. \n" })).toEqual({ sentences: ["One.", "Two."] });
    expect(explainFromTool("memory:explain", { sentences: [] })).toBeUndefined();
    expect(explainFromTool("memory:explain", '{"sentences":["One.", "Tw')).toBeUndefined();
    const many = Array.from({ length: 30 }, (_, i) => `Sentence ${i}. ${"word ".repeat(200)}`);
    const read = explainFromTool("memory:explain", { sentences: many });
    expect(read?.sentences).toHaveLength(EXPLAIN_LIMITS.sentences);
    expect(read?.sentences.every((s) => s.length <= EXPLAIN_LIMITS.chars)).toBe(true);
  });

  // Fails if agy's own MCP call naming memory's explain is missed, or one to another server is taken for it.
  it("reads agy's call_mcp_tool naming memory's explain", () => {
    const call = { ServerName: "memory", ToolName: "explain", Arguments: JSON.stringify(input) };
    expect(explainFromTool("call_mcp_tool", call)).toEqual({ sentences: input.sentences, title: "Memory" });
    expect(explainFromTool("call_mcp_tool", { ...call, ServerName: "other" })).toBeUndefined();
    expect(explainField(["Explain", "call_mcp_tool"], call)).toEqual({ explain: { sentences: input.sentences, title: "Memory" } });
  });

  // Fails if a provider's event would carry an `explain` field for a tool that is not the explain tool.
  it("adds the field to a tool event only for the explain tool", () => {
    expect(explainField("mcp__memory__explain", input)).toEqual({ explain: { sentences: input.sentences, title: "Memory" } });
    expect(explainField("Bash", { command: "ls" })).toEqual({});
  });
});
