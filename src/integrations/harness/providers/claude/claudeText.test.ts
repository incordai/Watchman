// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";

vi.mock("../../core/child", () => ({
  killChild: vi.fn(),
  resolveClaudeBinary: vi.fn(),
  spawnChild: vi.fn(),
  unwatchChild: vi.fn(),
  watchChild: vi.fn(),
  writeChild: vi.fn(),
}));

import * as child from "../../core/child";
import type { HarnessEvent } from "../../core/types";
import { newsSourceTools, runClaudeTextPrompt, textSettings, withMessageSnapshot } from "./claudeText";
import { buildClaudeSpawnArgs } from "./claudeProtocol";

describe("runClaudeTextPrompt", () => {
  it("reports what the call cost, as a coding turn does", async () => {
    let onLine: (line: string) => void = () => {};
    vi.mocked(child.resolveClaudeBinary).mockResolvedValue({ path: "claude" } as never);
    vi.mocked(child.watchChild).mockImplementation(((_id: string, line: (l: string) => void) => {
      onLine = line;
    }) as never);
    vi.mocked(child.spawnChild).mockImplementation((async () => {
      onLine(JSON.stringify({ type: "system", subtype: "init" }));
    }) as never);
    vi.mocked(child.writeChild).mockImplementation((async () => {
      onLine(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Hello." }] } }));
      onLine(
        JSON.stringify({
          type: "result",
          subtype: "success",
          is_error: false,
          result: "Hello.",
          session_id: "s1",
          total_cost_usd: 0.0123,
          usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 40 },
        }),
      );
    }) as never);
    vi.mocked(child.killChild).mockResolvedValue(undefined as never);

    const events: HarnessEvent[] = [];
    const reply = await runClaudeTextPrompt({ cwd: "C:/chat", prompt: "hi", onEvent: (e) => events.push(e) });
    expect(reply).toBe("Hello.");
    expect(events.find((e) => e.type === "turn.metrics")).toMatchObject({
      inputTokens: 10,
      outputTokens: 20,
      cacheReadTokens: 300,
      cacheWriteTokens: 40,
      // One process per prompt: its running total is this call's cost.
      costUsd: 0.0123,
    });
  });

  // The owner, Mac, 2026-11-18: Chat asked to draw a formula; the reply used the board, and its last paragraph showed
  // twice. A reply that calls a tool is two messages; Claude resends each message's own text when it ends, and the
  // second copy was joined to the whole reply instead of to the second message.
  it("a reply that used a tool keeps each message's text once", async () => {
    let onLine: (line: string) => void = () => {};
    const delta = (text: string) =>
      JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
    const message = (content: unknown[]) => JSON.stringify({ type: "assistant", message: { content } });
    const first = "I'll draw the distributive law on the whiteboard.";
    const second = "I've drawn two multiplication formulas on the board.";
    vi.mocked(child.resolveClaudeBinary).mockResolvedValue({ path: "claude" } as never);
    vi.mocked(child.watchChild).mockImplementation(((_id: string, line: (l: string) => void) => {
      onLine = line;
    }) as never);
    vi.mocked(child.spawnChild).mockImplementation((async () => {
      onLine(JSON.stringify({ type: "system", subtype: "init" }));
    }) as never);
    vi.mocked(child.writeChild).mockImplementation((async () => {
      onLine(delta("I'll draw the distributive law "));
      onLine(delta("on the whiteboard."));
      onLine(message([{ type: "text", text: first }]));
      onLine(message([{ type: "tool_use", id: "t1", name: "mcp__whiteboard__draw", input: {} }]));
      onLine(delta("I've drawn two multiplication "));
      onLine(delta("formulas on the board."));
      onLine(message([{ type: "text", text: second }]));
      onLine(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: second, session_id: "s2" }));
    }) as never);
    vi.mocked(child.killChild).mockResolvedValue(undefined as never);

    const reply = await runClaudeTextPrompt({ cwd: "C:/chat", prompt: "Draw a formula for multiplication" });
    expect(reply).toBe(first + second);
  });

  it("a reply whose messages arrive only as full copies, with no streamed text, keeps each once", () => {
    const session = { output: "", messageStart: 0 };
    session.output = withMessageSnapshot(session, "First.");
    session.output = withMessageSnapshot(session, "Second.");
    expect(session.output).toBe("First.Second.");
  });
});

describe("textSettings", () => {
  it("keeps a read-only side question in plan mode with no turn limit, so it can read before answering", () => {
    const settings = textSettings("claude-haiku-4-5", undefined, "plan");
    expect(settings.permissionMode).toBe("plan");
    // One turn ended it before any tool's answer came back (upstream #555).
    expect(settings.maxTurns).toBeUndefined();
    expect(settings.allowedTools).toBeUndefined();
  });

  it("gives Watchman's own helpers (titles, commit messages) no tools at all", () => {
    const settings = textSettings("claude-haiku-4-5", undefined, undefined, false, true);
    expect(settings.tools).toEqual([]);
    expect(settings.allowedTools).toBeUndefined();
    expect(settings.key).not.toBe(textSettings("claude-haiku-4-5").key);
    // A plain call without the flag is unchanged.
    expect(textSettings("claude-haiku-4-5").tools).toBeUndefined();
  });

  it("gives a research reply room to search and read, with the web tools as its only built-in tools", () => {
    const settings = textSettings("claude-haiku-4-5", undefined, "plan", true, false, []);
    expect(settings.maxTurns).toBe(8);
    // Read-only by construction: nothing but the two web tools exists.
    expect(settings.tools).toEqual(["WebSearch", "WebFetch"]);
    expect(settings.allowedTools).toEqual(["WebSearch", "WebFetch"]);
    expect(settings.mcpServers).toEqual({});
    // Plan mode's instructions made Claude refuse to search at all.
    expect(settings.permissionMode).toBeUndefined();
  });

  it("gives a /btw the web and the project's files, pre-approved, and nothing that can change anything", () => {
    const settings = textSettings("m", undefined, "plan", true, false, [], true);
    expect(settings.tools).toEqual(["WebSearch", "WebFetch", "Read", "Glob", "Grep"]);
    expect(settings.allowedTools).toEqual(settings.tools);
    expect(settings.permissionMode).toBeUndefined();
    // Reading before answering takes turns: one limit ended it before a tool's answer came back.
    expect(settings.maxTurns).toBeUndefined();
    expect(settings.key).not.toBe(textSettings("m", undefined, "plan", true, false, []).key);
  });

  it("starts a new process when research is switched on or off", () => {
    expect(textSettings("m", undefined, "plan", true).key).not.toBe(textSettings("m", undefined, "plan").key);
  });
});

/*
 * THE EXPLAIN TOOL IN A CHAT REPLY (the owner, 2026-11-17: a normal question is answered with a spoken dot-art
 * explanation in the chat). Claude's chat process runs with only the MCP servers it is given (`--strict-mcp-config`),
 * so a Chat page reply is given the engine's `memory` server with its `explain` tool alone pre-approved.
 */
describe("a chat reply's explain tool", () => {
  // Fails if a Chat page reply cannot call the explain tool, with or without the agent's own tools.
  it("gives a chat reply the engine's memory server, with only explain allowed", () => {
    for (const research of [false, true]) {
      const settings = textSettings("m", undefined, "plan", research, false, [], false, true);
      expect(settings.mcpServers?.memory?.url).toMatch(/\/v1\/memory\/mcp$/);
      expect(settings.allowedTools).toContain("mcp__memory__explain");
      expect(settings.allowedTools?.filter((t) => t.startsWith("mcp__memory__"))).toEqual(["mcp__memory__explain"]);
      const args = buildClaudeSpawnArgs({ isolated: true, mcpServers: settings.mcpServers, allowedTools: settings.allowedTools });
      expect(JSON.parse(args[args.indexOf("--mcp-config") + 1]!).mcpServers.memory.type).toBe("http");
    }
  });

  // Fails if Watchman's own helpers (titles, commit messages) or a side question get the tool, or a process
  // started without it is reused for a reply that needs it.
  it("gives it to nothing else, and starts a new process for it", () => {
    expect(textSettings("m", undefined, "plan").mcpServers).toBeUndefined();
    expect(textSettings("m", undefined, undefined, false, true, [], false, true).mcpServers).toBeUndefined();
    expect(textSettings("m", undefined, "plan", false, false, [], false, true).key).not.toBe(textSettings("m", undefined, "plan").key);
  });
});

/*
 * WATCHMAN WHITEBOARD IN A CHAT REPLY (the owner, 2026-11-17: the board must work on the Chat page too). The chat's
 * Claude is isolated (`--strict-mcp-config`); it is given the board's stdio server alone, as the engine wrote it for
 * every agent (src-tauri memory_engine/chat_board.rs), with its tools pre-approved, and nothing else beyond what it had.
 */
describe("a chat reply's whiteboard", () => {
  const board = {
    type: "stdio" as const,
    command: "/usr/local/bin/node",
    args: ["/Applications/Watchman.app/Contents/Resources/whiteboard/skills/talk-on-board/scripts/mcp.js"],
    env: { GRWB_DATA_DIR: "/Users/o/.incord/whiteboard" },
  };
  const news = [{ id: "trendkia", name: "TrendKia", url: "https://mcp.example/mcp", enabled: true }] as never;

  // Fails if a Chat page reply has no board, or gets any server or tool beyond the board, explain and its news.
  it("gives a chat reply the board's server and tools, and still only its own others", () => {
    for (const research of [false, true]) {
      const settings = textSettings("m", undefined, "plan", research, false, research ? news : [], false, true, board);
      expect(settings.mcpServers?.whiteboard).toEqual(board);
      expect(Object.keys(settings.mcpServers ?? {}).sort()).toEqual(research ? ["memory", "trendkia", "whiteboard"] : ["memory", "whiteboard"]);
      expect(settings.allowedTools).toContain("mcp__whiteboard__*");
      expect(settings.allowedTools?.filter((t) => t.startsWith("mcp__") && !t.startsWith("mcp__trendkia__"))).toEqual([
        "mcp__memory__explain",
        "mcp__whiteboard__*",
      ]);
      const args = buildClaudeSpawnArgs({ isolated: true, mcpServers: settings.mcpServers, allowedTools: settings.allowedTools });
      expect(args).toContain("--strict-mcp-config");
      expect(JSON.parse(args[args.indexOf("--mcp-config") + 1]!).mcpServers.whiteboard).toEqual(board);
    }
  });

  // The lead, 2026-11-17: plan mode must not hold the board's draws, and a research chat's turn limit must not cut a
  // drawing short. Fails if a chat with the board runs in plan mode, has any built-in tool beyond the web (research),
  // or keeps the 8-turn limit; or a chat without the board changes.
  it("lets a chat with the board draw: no plan mode, no other tools, room for the steps", () => {
    const plain = textSettings("m", undefined, "plan", false, false, [], false, true, board);
    expect(plain.permissionMode).toBeUndefined();
    expect(plain.tools).toEqual([]);
    expect(plain.maxTurns).toBeUndefined();
    const research = textSettings("m", undefined, "plan", true, false, news, false, true, board);
    expect(research.permissionMode).toBeUndefined();
    expect(research.tools).toEqual(["WebSearch", "WebFetch"]);
    expect(research.maxTurns).toBeGreaterThanOrEqual(30);
    // Every tool it may run is pre-approved; nothing else exists to act.
    expect(research.allowedTools).toEqual(["WebSearch", "WebFetch", "mcp__trendkia__*", "mcp__memory__explain", "mcp__whiteboard__*"]);
    // No board: as before (plan mode; research keeps its 8 turns).
    expect(textSettings("m", undefined, "plan", false, false, [], false, true, null).permissionMode).toBe("plan");
    expect(textSettings("m", undefined, "plan", true, false, news, false, true, null).maxTurns).toBe(8);
  });

  // Fails if Watchman's own helpers or a side question get the board, a chat without one (none shipped, not wired)
  // breaks, or a process started without the board is reused for a reply that has it.
  it("gives it to nothing else, and works without one", () => {
    expect(textSettings("m", undefined, "plan", false, false, [], false, false, board).mcpServers).toBeUndefined();
    expect(textSettings("m", undefined, undefined, false, true, [], false, true, board).mcpServers).toBeUndefined();
    const without = textSettings("m", undefined, "plan", false, false, [], false, true, null);
    expect(Object.keys(without.mcpServers ?? {})).toEqual(["memory"]);
    expect(without.allowedTools).not.toContain("mcp__whiteboard__*");
    expect(textSettings("m", undefined, "plan", false, false, [], false, true, board).key).not.toBe(without.key);
  });
});

// The owner, 2026-10-30: "trendkia is still not used by any AI model in chat".
describe("a chat reply's news sources", () => {
  const sources = [
    { id: "news-on", label: "On", url: "https://news.example/mcp", enabled: true },
    { id: "news-off", label: "Off", url: "https://off.example/mcp", enabled: false },
  ];

  it("gives a research reply each enabled source as an MCP server, its tools allowed, a disabled one neither", () => {
    const settings = textSettings("m", undefined, "plan", true, false, sources);
    expect(settings.mcpServers).toEqual({ "news-on": { type: "http", url: "https://news.example/mcp" } });
    expect(settings.allowedTools).toEqual(["WebSearch", "WebFetch", "mcp__news-on__*"]);
    expect(settings.allowedTools).not.toContain("mcp__news-off__*");
  });

  it("puts the servers in the spawn's own MCP config, so the isolated process has them", () => {
    const settings = textSettings("m", undefined, "plan", true, false, sources);
    const args = buildClaudeSpawnArgs({ isolated: true, mcpServers: settings.mcpServers, allowedTools: settings.allowedTools });
    const config = JSON.parse(args[args.indexOf("--mcp-config") + 1]!);
    expect(config).toEqual({ mcpServers: { "news-on": { type: "http", url: "https://news.example/mcp" } } });
    expect(args).toContain("--strict-mcp-config");
    expect(args.slice(args.indexOf("--allowedTools"))).toContain("mcp__news-on__*");
  });

  it("gives no source to a reply without research, and restarts when the sources change", () => {
    const plain = textSettings("m", undefined, "plan", false, false, sources);
    expect(plain.mcpServers).toBeUndefined();
    expect(plain.allowedTools).toBeUndefined();
    expect(textSettings("m", undefined, "plan", true, false, sources).key).not.toBe(
      textSettings("m", undefined, "plan", true, false, []).key,
    );
  });

  it("names a server from its id with only what a tool name can hold", () => {
    const named = newsSourceTools([{ id: "my source.1", label: "x", url: "https://a.example/mcp", enabled: true }]);
    expect(named.allowed).toEqual(["mcp__my_source_1__*"]);
  });
});
