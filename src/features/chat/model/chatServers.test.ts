// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { chatHttpServers, codexChatOverrides } from "./chatServers";
import { textSettings } from "../../../integrations/harness/providers/claude/claudeText";
import type { McpSource } from "../../plugins/model/mcpSources";

/*
 * ONE SET FOR EVERY CHAT PAGE AGENT (the owner, 2026-11-17: one platform, every agent gets exactly the same, never
 * Claude first). A Chat page reply has Watchman Whiteboard, the engine's memory (for explain) and, with research, the
 * enabled news sources, and nothing else: Claude by its --strict-mcp-config list (claudeText.ts), Codex by switching
 * off every other server it has (codexChatOverrides), agy by a home of its own holding exactly these
 * (src-tauri chat_board.rs agy_chat_config, given chatHttpServers and its own board entry).
 */
const sources: McpSource[] = [
  { id: "trendkia", label: "TrendKia", url: "https://mcp.example/mcp", enabled: true },
  { id: "off source", label: "Off", url: "https://off.example/mcp", enabled: false },
];
const board = {
  type: "stdio" as const,
  command: "/usr/local/bin/node",
  args: ["/Applications/Watchman.app/Contents/Resources/whiteboard/skills/talk-on-board/scripts/mcp.js"],
  env: { GRWB_DATA_DIR: "/Users/o/.incord/whiteboard" },
};

describe("the Chat page agents' MCP set (Zero internal MCP)", () => {
  it("excludes internal memory and studio MCP servers and keeps only enabled external sources with research", () => {
    expect(Object.keys(chatHttpServers(false, sources))).toEqual([]);
    expect(Object.keys(chatHttpServers(false, sources, true))).toEqual([]);
    const withNews = chatHttpServers(true, sources);
    expect(withNews).toEqual({ trendkia: "https://mcp.example/mcp" });
  });

  // Fails if Codex keeps any internal server (memory, whiteboard, incode) or drops enabled external sources.
  it("Codex: every internal server (including whiteboard) is switched off, and only enabled external sources are added", () => {
    const http = chatHttpServers(true, sources);
    const got = codexChatOverrides({ servers: ["memory", "github", "whiteboard", "incode"], board: true }, http);
    expect(got.servers.sort()).toEqual(["trendkia"]);
    expect(got.args).toEqual([
      "-c",
      "mcp_servers.memory.enabled=false",
      "-c",
      "mcp_servers.github.enabled=false",
      "-c",
      "mcp_servers.whiteboard.enabled=false",
      "-c",
      "mcp_servers.incode.enabled=false",
      "-c",
      `mcp_servers.trendkia={url="https://mcp.example/mcp"}`,
    ]);
    // With research off: every internal server including whiteboard is switched off.
    const notOurs = codexChatOverrides({ servers: ["memory", "whiteboard"], board: false }, chatHttpServers(false, sources));
    expect(notOurs.servers).toEqual([]);
    expect(notOurs.args).toEqual([
      "-c",
      "mcp_servers.memory.enabled=false",
      "-c",
      "mcp_servers.whiteboard.enabled=false",
    ]);
    // With research off and no servers: zero MCP servers added.
    const bare = codexChatOverrides({ servers: [], board: false }, chatHttpServers(false, sources));
    expect(bare.servers).toEqual([]);
    expect(bare.args).toEqual([]);
    // A name Codex cannot be told about by -c is reported, never silently kept.
    expect(codexChatOverrides({ servers: ["my.server"], board: false }, {}).unswitchable).toEqual(["my.server"]);
  });

  // Fails if any Chat page agent's set differs from another's (the owner: one platform, zero internal MCP).
  it("is the same for Claude, Codex and agy (zero internal MCP)", () => {
    for (const research of [false, true]) {
      const http = chatHttpServers(research, sources);
      const claude = Object.keys(
        textSettings("m", undefined, "plan", research, false, sources, false, true, board).mcpServers ?? {},
      ).sort();
      const codex = codexChatOverrides({ servers: ["memory", "whiteboard", "other"], board: true }, http).servers.sort();
      // agy's home holds `http` alone (chat_board.rs agy_chat_config, tested in Rust).
      const agy = [...Object.keys(http)].sort();
      expect(codex).toEqual(claude);
      expect(agy).toEqual(claude);
    }
  });
});
