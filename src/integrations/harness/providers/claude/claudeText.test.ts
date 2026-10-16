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
import { runClaudeTextPrompt, textSettings } from "./claudeText";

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

  it("gives a research reply room to search and read, with the web tools as its only tools", () => {
    const settings = textSettings("claude-haiku-4-5", undefined, "plan", true);
    expect(settings.maxTurns).toBe(8);
    // Read-only by construction: nothing but the two web tools exists.
    expect(settings.tools).toEqual(["WebSearch", "WebFetch"]);
    expect(settings.allowedTools).toEqual(["WebSearch", "WebFetch"]);
    // Plan mode's instructions made Claude refuse to search at all.
    expect(settings.permissionMode).toBeUndefined();
  });

  it("starts a new process when research is switched on or off", () => {
    expect(textSettings("m", undefined, "plan", true).key).not.toBe(textSettings("m", undefined, "plan").key);
  });
});
