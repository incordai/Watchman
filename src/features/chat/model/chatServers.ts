// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { MEMORY_ENGINE_ORIGIN } from "../../memory/model/memoryEngine";
import { mcpServerName, type McpSource } from "../../plugins/model/mcpSources";

/*
 * ONE MCP SET FOR EVERY CHAT PAGE AGENT (the owner, 2026-11-17: one platform, every agent gets exactly the same).
 * A Chat page reply has Watchman Whiteboard (`whiteboard`, the engine's own entry for that agent, only when it runs
 * this install's board: src-tauri memory_engine/chat_board.rs), the engine's `memory` (for explain), and with research
 * the enabled news sources, and nothing else:
 * - Claude: its --strict-mcp-config list (`claudeText.ts` textSettings);
 * - Codex: every other server it has switched off for the reply ([`codexChatOverrides`], `codexText.ts`);
 * - agy: a home of its own whose MCP config holds exactly these (`antigravityText.ts`, chat_board.rs chat_agy_home).
 */

/** The board's server name in every agent (the engine's providers::whiteboard NAME). */
export const CHAT_BOARD_SERVER = "whiteboard";

/** The address servers of a Chat page reply, by name: the engine's memory, optional studio MCP, and with research the enabled news sources. */
export function chatHttpServers(research: boolean, sources: readonly McpSource[], studio = false): Record<string, string> {
  const servers: Record<string, string> = { memory: `${MEMORY_ENGINE_ORIGIN}${ENGINE_API.account.mcp}` };
  if (studio) servers.studio = `${MEMORY_ENGINE_ORIGIN}${ENGINE_API.studio.mcp}`;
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
  const keep = new Set([...Object.keys(http), ...(found.board ? [CHAT_BOARD_SERVER] : [])]);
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
