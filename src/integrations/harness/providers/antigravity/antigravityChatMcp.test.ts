import { describe, expect, it, vi } from "vitest";

/*
 * A CHAT PAGE AGY REPLY HAS THE CHAT'S SET ALONE (the owner, 2026-11-17: every Chat page agent gets the same).
 * agy has no per-run MCP switch, so the reply runs in a home of its own whose MCP config Watchman writes with the
 * set (src-tauri chat_board.rs chat_agy_home; tried with agy 1.5.10: `agy mcp list` there lists only those).
 */
const invoked: Array<[string, unknown]> = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: unknown) => {
    invoked.push([command, args]);
    return true;
  },
}));
const spawned: unknown[][] = [];
let onLine: ((line: string) => void) | undefined;
const SUCCESS = '{"event":"result","result":{"conversation_id":"c1","status":"SUCCESS","response":"ok","num_turns":1}}';
vi.mock("../../core/child", () => ({
  resolveAgyCliBinary: async () => ({ path: "/fake/agy" }),
  execChild: async () => "",
  spawnChild: async (...args: unknown[]) => {
    spawned.push(args);
  },
  watchChild: (_id: string, line: (value: string) => void) => {
    onLine = line;
  },
  writeChild: async () => {
    onLine?.(SUCCESS);
  },
  killChild: async () => undefined,
  unwatchChild: () => undefined,
}));
vi.mock("../../../../features/plugins/model/mcpSources", () => ({
  loadMcpSources: () => [{ id: "trendkia", label: "TrendKia", url: "https://mcp.example/mcp", enabled: true }],
  mcpServerName: (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "_"),
}));
vi.mock("../../../../shared/appLog", () => ({ appLog: () => undefined }));

const { runAntigravityTextPrompt, prepareAgyChatHome } = await import("./antigravityText");

describe("a Chat page agy reply's MCP servers", () => {
  // Fails if the reply does not run in the chat's home, or that home is not written with exactly the set first.
  it("writes the chat's set into its own home, then runs there", async () => {
    invoked.length = 0;
    spawned.length = 0;
    expect(await runAntigravityTextPrompt({ cwd: "/chat", prompt: "hi", explain: true, research: true })).toBe("ok");
    expect(invoked).toEqual([
      ["chat_agy_home", { http: { memory: expect.stringMatching(/\/v1\/memory\/mcp$/), trendkia: "https://mcp.example/mcp" } }],
    ]);
    expect(spawned[0]?.[6]).toEqual({ chatHome: true });
  });

  // Fails if Watchman's own helpers (titles, commit messages) run in the chat's home.
  it("leaves every other agy run as it was", async () => {
    invoked.length = 0;
    spawned.length = 0;
    await runAntigravityTextPrompt({ cwd: "/chat", prompt: "title this" });
    expect(invoked).toEqual([]);
    expect(spawned[0]?.[6]).toEqual({});
  });

  // Fails if a home that cannot be written stops the reply, or the reply runs in a home without the set.
  it("runs with agy's own setup when the home cannot be written", async () => {
    expect(await prepareAgyChatHome(false, async () => Promise.reject(new Error("disk full")))).toBe(false);
    expect(await prepareAgyChatHome(false, async () => true)).toBe(true);
  });
});
