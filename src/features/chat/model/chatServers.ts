// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { mcpServerName, type McpSource } from "../../plugins/model/mcpSources";

/*
 * ZERO INTERNAL MCP FOR CHAT PAGE AGENTS:
 * Internal Incord services (`memory`, `studio`, and `whiteboard`) are reached over direct local REST APIs
 * (`/v1/memory/tools/incord_call`, `/v1/memory/tools/{name}`, `/v1/memory/studio/*`, `inmem tool <name>`)
 * — never mounted as stdio or HTTP MCP servers on the Chat page.
 * `chatHttpServers` only passes explicit user-enabled external third-party MCP sources (when research is on).
 */

/** The board's server name in every agent (the engine's providers::whiteboard NAME). */
export const CHAT_BOARD_SERVER = "whiteboard";

/** External HTTP MCP servers of a Chat page reply: user-enabled external sources when research is on (zero internal MCP). */
export function chatHttpServers(research: boolean, sources: readonly McpSource[], _studio = false): Record<string, string> {
  const servers: Record<string, string> = {};
  if (!research) return servers;
  for (const source of sources) {
    const name = mcpServerName(source.id);
    if (source.enabled && name && name !== CHAT_BOARD_SERVER && source.url.trim()) servers[name] = source.url.trim();
  }
  return servers;
}

/** What `codex mcp list --json` says Codex has switched on, and whether its board is this install's (harness.rs). */
export type CodexServersFound = { servers: readonly string[]; board: boolean };

/** A name `-c mcp_servers.<name>...` can carry (Codex splits the key on dots, with no quoting). */
const PLAIN_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The `-c` overrides a Chat page Codex reply starts with: every server Codex has that is not in the chat's set is
 * switched off (`enabled=false`, which Codex 0.167 honours per server; a whole-table `mcp_servers={}` only merges),
 * and each of `http` it lacks is added by its address. Its own board stays only when it is this install's. Codex's
 * own entries for the set's names are kept as the engine wrote them. `servers`: the reply's set after this;
 * `unswitchable`: servers that cannot be named in `-c`, still on (logged by the caller).
 */
export function codexChatOverrides(
  found: CodexServersFound,
  http: Readonly<Record<string, string>>,
): { args: string[]; servers: string[]; unswitchable: string[] } {
  // Zero internal MCP: even `whiteboard` is disabled in Codex Chat (Watchman executes Whiteboard via HTTP API).
  const keep = new Set(Object.keys(http));
  const args: string[] = [];
  const servers: string[] = [];
  const unswitchable: string[] = [];
  for (const name of found.servers) {
    if (keep.has(name)) {
      servers.push(name);
    } else if (PLAIN_NAME.test(name)) {
      args.push("-c", `mcp_servers.${name}.enabled=false`);
    } else {
      unswitchable.push(name);
    }
  }
  for (const [name, url] of Object.entries(http)) {
    if (found.servers.includes(name) || !PLAIN_NAME.test(name)) continue;
    // A TOML basic string: JSON's escaping is TOML's for an address.
    args.push("-c", `mcp_servers.${name}={url=${JSON.stringify(url)}}`);
    servers.push(name);
  }
  return { args, servers, unswitchable };
}
