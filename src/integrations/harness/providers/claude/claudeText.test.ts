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
import { newsSourceTools, runClaudeTextPrompt, textSettings } from "./claudeText";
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
