// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { mcpServerProblems, newsSourceTools, textSettings } from "./claudeText";
import { buildClaudeSpawnArgs } from "./claudeProtocol";
import { DEFAULT_MCP_SOURCES } from "../../../../features/plugins/model/mcpSources";

// The owner, 2026-11-05: asked for any news, a chat reply said it had no access.
describe("Claude's chat process and the news source", () => {
  it("reports a news server that did not connect, so it is shown instead of 'no access'", () => {
    expect(mcpServerProblems({ mcp_servers: [{ name: "trendkia", status: "connected" }] })).toEqual([]);
    expect(mcpServerProblems({ mcp_servers: [{ name: "trendkia", status: "failed" }, { name: "b", status: "pending" }] })).toEqual([
      "trendkia (failed)",
      "b (pending)",
    ]);
    expect(mcpServerProblems({})).toEqual([]);
    expect(mcpServerProblems({ mcp_servers: "nope" })).toEqual([]);
  });

  it("is started with TrendKia, its tools allowed with no prompt, from the shipped default list", () => {
    expect(DEFAULT_MCP_SOURCES.map((s) => [s.id, s.url, s.enabled])).toEqual([["trendkia", "https://mcp.trendkia.com", true]]);
    const settings = textSettings("claude-haiku-4-5", undefined, "plan", true, false, DEFAULT_MCP_SOURCES);
    const args = buildClaudeSpawnArgs({ isolated: true, tools: settings.tools, allowedTools: settings.allowedTools, mcpServers: settings.mcpServers });
    expect(args).toContain("--strict-mcp-config");
    expect(args[args.indexOf("--mcp-config") + 1]).toBe(JSON.stringify({ mcpServers: { trendkia: { type: "http", url: "https://mcp.trendkia.com" } } }));
    expect(args.slice(args.indexOf("--allowedTools") + 1)).toEqual(["WebSearch", "WebFetch", "mcp__trendkia__*"]);
    expect(newsSourceTools(DEFAULT_MCP_SOURCES).allowed).toEqual(["mcp__trendkia__*"]);
  });
});
