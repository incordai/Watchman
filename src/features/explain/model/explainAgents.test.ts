// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { mapCodexNotification } from "../../../integrations/harness/providers/codex/codexProtocol";
import { eventsFromAcpUpdate } from "../../../integrations/harness/providers/antigravity/antigravityProtocol";
import { AgyCliTranslator } from "../../../integrations/harness/providers/antigravity/antigravityCliProtocol";
import { applyHarnessEvent } from "../../../integrations/harness/core/apply";
import type { HarnessEvent } from "../../../integrations/harness/core/types";
import { newSession } from "../../sessions/model/session";

/*
 * THE EXPLAIN TOOL FOR EACH AGENT (the owner, 2026-11-17: the same MCP tool every agent gets). The engine serves
 * `explain` on its `memory` server to every agent; each agent's events are read here as Watchman reads them live,
 * and the call's block must carry the sentences the card plays. Claude Code: `claudeLive.test.ts`; OpenCode:
 * `opencodeLive.test.ts`; Claude on the Chat page: `claudeText.test.ts`.
 */
const input = { sentences: ["The engine keeps notes.", "Agents read them first."] };

const blockOf = (events: HarnessEvent[], callId: string) =>
  events.reduce(applyHarnessEvent, newSession("codex", "/repo")).blocks.find((b) => b.tool?.callId === callId);

describe("the explain tool for each agent", () => {
  // Fails if a Codex call to the memory server's explain tool does not carry its sentences.
  it("Codex: an MCP tool call to memory's explain", () => {
    const item = { id: "mcp_1", type: "mcpToolCall", server: "memory", tool: "explain", status: "inProgress", arguments: input };
    const events = [
      ...mapCodexNotification("item/started", { item }).events,
      ...mapCodexNotification("item/completed", { item: { ...item, status: "completed" } }).events,
    ];
    expect(blockOf(events, "mcp_1")?.explain).toEqual(input);
    const other = { ...item, id: "mcp_2", tool: "context" };
    expect(blockOf(mapCodexNotification("item/started", { item: other }).events, "mcp_2")?.explain).toBeUndefined();
  });

  // Fails if agy's stream-json call (its call_mcp_tool naming server memory and tool explain) is missed.
  it("agy: its call_mcp_tool to memory's explain", () => {
    const translator = new AgyCliTranslator();
    translator.startTurn();
    const step = (state: string) =>
      JSON.stringify({
        event: "step_update",
        step_update: {
          conversation_id: "a75f353c-901a-49bc-86f6-2b6e9f52eeb0",
          step_index: 4,
          state,
          step_type: "tool",
          tool_name: "call_mcp_tool",
          tool_info: { name: "call_mcp_tool", parameters: { ServerName: "memory", ToolName: "explain", Arguments: JSON.stringify(input) } },
        },
      });
    const events = [step("ACTIVE"), step("DONE")].flatMap((line) => translator.read(line).events);
    const call = events.find((e) => e.type === "tool.started");
    expect(call && "callId" in call ? blockOf(events, call.callId)?.explain : undefined).toEqual(input);
  });

  // Fails if an ACP agent's call (agy over ACP) to the explain tool is missed, by its name or its title.
  it("agy over ACP: a tool call named for memory's explain", () => {
    for (const named of [{ title: "memory/explain" }, { title: "Explain", name: "mcp__memory__explain" }]) {
      const events = eventsFromAcpUpdate({
        update: { sessionUpdate: "tool_call", toolCallId: "acp_1", status: "in_progress", rawInput: input, ...named },
      });
      expect(blockOf(events, "acp_1")?.explain).toEqual(input);
    }
  });
});
