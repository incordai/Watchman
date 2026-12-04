// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";

/*
 * A CHAT PAGE CODEX REPLY HAS THE CHAT'S SET ALONE (the owner, 2026-11-17: every Chat page agent gets the same:
 * Watchman Whiteboard, memory for explain, the enabled news sources, nothing else). What Codex says it has
 * (`codex mcp list --json`, harness.rs chat_codex_servers) becomes the `-c` overrides its app-server starts with.
 */
const found = vi.fn();
vi.mock("../../core/child", () => ({
  chatCodexServers: (...args: unknown[]) => found(...args),
  resolveCodexBinary: async () => ({ path: "/fake/codex" }),
  spawnChild: async () => undefined,
  killChild: async () => undefined,
  unwatchChild: () => undefined,
  watchChild: () => undefined,
  writeChild: async () => undefined,
}));
vi.mock("../../../../features/plugins/model/mcpSources", () => ({
  loadMcpSources: () => [{ id: "trendkia", label: "TrendKia", url: "https://mcp.example/mcp", enabled: true }],
  mcpServerName: (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "_"),
}));
vi.mock("../../../../shared/appLog", () => ({ appLog: () => undefined }));

const { codexChatArgs } = await import("./codexText");
const account = { provider: "codex" as const, id: "default" };

describe("a Chat page Codex reply's MCP servers", () => {
  // Fails if Codex keeps any server outside the external research set (zero internal MCP on the Chat page:
  // memory and whiteboard are switched off too), or the reply is not asked about this account and folder.
  it("switches off every server Codex has outside the set, for the reply's account and folder", async () => {
    found.mockResolvedValueOnce({ servers: ["memory", "github", "whiteboard", "trendkia"], board: true });
    expect(await codexChatArgs("/fake/codex", "/chat", account, true)).toEqual({
      args: [
        "-c",
        "mcp_servers.memory.enabled=false",
        "-c",
        "mcp_servers.github.enabled=false",
        "-c",
        "mcp_servers.whiteboard.enabled=false",
      ],
      board: true,
    });
    expect(found).toHaveBeenLastCalledWith("/fake/codex", "/chat", account);
    // Without research: no news source either; another install's board: none, and its turns stay plan turns.
    found.mockResolvedValueOnce({ servers: ["memory", "github", "whiteboard", "trendkia"], board: false });
    expect(await codexChatArgs("/fake/codex", "/chat", account, false)).toEqual({
      args: [
        "-c",
        "mcp_servers.memory.enabled=false",
        "-c",
        "mcp_servers.github.enabled=false",
        "-c",
        "mcp_servers.whiteboard.enabled=false",
        "-c",
        "mcp_servers.trendkia.enabled=false",
      ],
      board: false,
    });
  });

  // Fails if a Codex that cannot be asked stops the reply.
  it("runs with Codex's own setup when Codex cannot be asked", async () => {
    found.mockRejectedValueOnce(new Error("codex mcp list failed"));
    expect(await codexChatArgs("/fake/codex", "/chat", account, true)).toEqual({ args: [], board: false });
  });
});
