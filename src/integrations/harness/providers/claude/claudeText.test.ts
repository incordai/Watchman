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
 * ZERO INTERNAL MCP FOR EXPLAIN:
 * Internal Incord services (`memory`, `studio`, `whiteboard`) are called over direct local REST APIs
 * (`/v1/memory/tools/{name}`, `/v1/memory/studio/*`) — never mounted as MCP servers on the Chat page.
 */
describe("a chat reply's explain tool (zero internal MCP)", () => {
  it("does not mount the internal memory MCP server on the Chat page", () => {
    for (const research of [false, true]) {
      const settings = textSettings("m", undefined, "plan", research, false, [], false, true);
      expect(settings.mcpServers?.memory).toBeUndefined();
      expect(settings.allowedTools ?? []).not.toContain("mcp__memory__explain");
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
 * ZERO INTERNAL MCP ON THE CHAT PAGE:
 * `memory`, `studio`, and `whiteboard` all run over direct local HTTP APIs (`inmem` `/v1/memory/tools/incord_call`),
 * so Claude's isolated Chat process mounts ONLY user-enabled external news/research MCP servers — never stdio whiteboard
 * or internal memory MCP.
 */
describe("a chat reply's whiteboard (zero internal stdio MCP)", () => {
  const board = {
    type: "stdio" as const,
    command: "/usr/local/bin/node",
    args: ["/Applications/Watchman.app/Contents/Resources/whiteboard/skills/talk-on-board/scripts/mcp.js"],
    env: { GRWB_DATA_DIR: "/Users/o/.incord/whiteboard" },
  };
  const news = [{ id: "trendkia", name: "TrendKia", url: "https://mcp.example/mcp", enabled: true }] as never;

  it("never mounts internal memory or stdio whiteboard MCP servers on the Chat page", () => {
    for (const research of [false, true]) {
      const settings = textSettings("m", undefined, "plan", research, false, research ? news : [], false, true, board);
      expect(settings.mcpServers?.whiteboard).toBeUndefined();
      expect(settings.mcpServers?.memory).toBeUndefined();
      expect(Object.keys(settings.mcpServers ?? {}).sort()).toEqual(research ? ["trendkia"] : []);
      expect(settings.allowedTools ?? []).not.toContain("mcp__whiteboard__*");
      expect(settings.allowedTools ?? []).not.toContain("mcp__memory__explain");
    }
  });

  it("keeps plain plan mode and research 8-turn cap without spawning stdio whiteboard MCP", () => {
    expect(textSettings("m", undefined, "plan", false, false, [], false, true, board).permissionMode).toBe("plan");
    expect(textSettings("m", undefined, "plan", true, false, news, false, true, board).maxTurns).toBe(8);
    expect(textSettings("m", undefined, "plan", false, false, [], false, false, board).mcpServers).toBeUndefined();
    expect(textSettings("m", undefined, undefined, false, true, [], false, true, board).mcpServers).toBeUndefined();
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
