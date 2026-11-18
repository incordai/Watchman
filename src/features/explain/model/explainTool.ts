// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * THE EXPLAIN TOOL'S CALLS (the owner, 2026-11-17): an agent explains a normal question with a spoken dot-art
 * deck inside the chat. The agent only writes the sentences it wants to say, through the engine's `explain` tool
 * on its `memory` MCP server (Inmem `agents/explain_tool.rs`), which every agent is given; it never picks or draws
 * the art. Watchman picks a scene for each sentence (`sceneMatch.ts`), speaks it (`explainVoice.ts`) and plays
 * the card (`ui/ExplainDeck.tsx`) in place of the tool call's row.
 *
 * Each agent's events name the call their own way: Claude Code `mcp__memory__explain`, Codex `memory:explain`,
 * OpenCode `memory_explain`, agy its `call_mcp_tool` naming server `memory` and tool `explain` (or, over ACP,
 * `memory/explain` or the tool's name alone). Each provider spreads
 * `explainField(name, input)` into its tool events (`integrations/harness/core/types.ts`), and
 * `core/apply.ts` keeps it on the tool's block, so the card is in the chat history with the rest of the turn.
 */

import type { Block } from "../../sessions/model/session";

/** What the card plays: the agent's sentences, in order, and an optional title. */
export interface ExplainMeta {
  sentences: string[];
  title?: string;
}

/** What one card shows at most: the engine's own limits (`explain_tool.rs` MAX_SENTENCES, MAX_CHARS). */
export const EXPLAIN_LIMITS = { sentences: 12, chars: 300 } as const;

const NAMES = /^(?:mcp__memory__|memory[:/._]|mcp_memory_)?explain$/;
/** agy's one tool for every MCP call: `{ ServerName, ToolName, Arguments }` (as the engine's guard reads it). */
const AGY_MCP_CALL = "call_mcp_tool";
const BRIDGE = /^(?:mcp__memory__|memory[:/._]|mcp_memory_)?incord_call$/;

/** Whether a tool call's name is the engine's explain tool, as one of the agents names it. */
export const isExplainTool = (name: string): boolean => NAMES.test(name.trim());

const asRecord = (value: unknown): Record<string, unknown> | undefined => {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
};

const cap = (text: string) =>
  text.length <= EXPLAIN_LIMITS.chars ? text : `${text.slice(0, EXPLAIN_LIMITS.chars - 1).trimEnd()}…`;

/** The card's sentences from a call's input: a list, or one text with one sentence per line. */
function sentencesOf(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(/\r?\n/) : [];
  return raw
    .filter((s): s is string => typeof s === "string")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, EXPLAIN_LIMITS.sentences)
    .map(cap);
}

/**
 * The card a tool call carries: its sentences and title when `name` is the explain tool (or `incord_call` naming
 * it), else undefined. An input still streaming in (JSON not yet whole) carries none yet.
 */
export function explainFromTool(name: string, input: unknown): ExplainMeta | undefined {
  let args = asRecord(input);
  if (!args) return undefined;
  if (name.trim() === AGY_MCP_CALL) {
    // agy runs every MCP tool through one tool of its own, naming the server and the tool in its input.
    const server = typeof args.ServerName === "string" ? args.ServerName.trim() : "";
    if (server !== "memory" || typeof args.ToolName !== "string" || !isExplainTool(args.ToolName)) return undefined;
    args = asRecord(args.Arguments);
    if (!args) return undefined;
  } else if (BRIDGE.test(name.trim())) {
    if (typeof args.name !== "string" || !isExplainTool(args.name)) return undefined;
    args = asRecord(args.arguments);
    if (!args) return undefined;
  } else if (!isExplainTool(name)) {
    return undefined;
  }
  const sentences = sentencesOf(args.sentences);
  if (!sentences.length) return undefined;
  const title = typeof args.title === "string" ? args.title.trim() : "";
  return title ? { sentences, title: cap(title) } : { sentences };
}

/**
 * A transcript block for an explanation kept outside a session (the Chat page keeps a reply's on its message,
 * `chat/model/chatStore.ts` ChatMessage.explains): the settled tool call the card is drawn for, `callId` its seed.
 */
export function explainBlock(id: string, callId: string, explain: ExplainMeta): Block {
  return {
    id,
    role: "tool",
    text: "Explanation",
    tool: { callId, title: "Explanation", status: "completed" },
    explain,
  };
}

/**
 * `{ explain }` for a provider to spread into a tool event, or nothing for any other tool. `name` may be several
 * names the event carries (ACP gives a title, a name, or both): the first that reads as the explain tool counts.
 */
export function explainField(name: string | readonly unknown[], input: unknown): { explain?: ExplainMeta } {
  const names = typeof name === "string" ? [name] : name.filter((n): n is string => typeof n === "string");
  for (const each of names) {
    const explain = explainFromTool(each, input);
    if (explain) return { explain };
  }
  return {};
}
