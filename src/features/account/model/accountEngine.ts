// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { ENGINE_API } from "../../../config/engineApi";
import { MEMORY_ENGINE_ORIGIN, record } from "../../memory/model/memoryEngine";
import { teamCall } from "../../team/model/teamEngine";
import { memoryServer } from "./memoryServer";

/*
 * Settings › Account, as the local Incord engine serves it: whether this
 * machine's memory syncs to an Incord account, stopping that, the MCP
 * connector address, and which model embeds. Routes and shapes follow the
 * engine (`router.rs`, `api/account.rs`, `api/settings_api.rs`) and the Incord
 * dashboard's client (`incord-dashboard/src/api.ts`).
 *
 * Every call goes through `teamCall`, which keeps the engine's own refusal
 * text — "backfill_rows_per_min must be a whole number…" is the fix, where
 * "answered 400" is not.
 */

const str = (value: unknown) => (typeof value === "string" ? value : "");
const optNum = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** The address other apps on this machine add as an MCP connector (`router.rs` `/v1/memory/mcp`). */
export const MCP_URL = `${MEMORY_ENGINE_ORIGIN}${ENGINE_API.account.mcp}`;

/** The engine's own ceiling on background embedding pace (`settings_api.rs` `MAX_BACKFILL_ROWS_PER_MIN`). */
export const MAX_EMBED_PACE = 100_000;

/* ── Engine reachability ─────────────────────────────────────────────────── */

export interface EngineHealth {
  ok: boolean;
  version: string;
}

export const fetchEngineHealth = async (): Promise<EngineHealth> => {
  const body = await teamCall(ENGINE_API.account.health);
  return { ok: body.ok === true, version: str(body.version) };
};

/* ── Cloud sync ──────────────────────────────────────────────────────────── */

/**
 * Whether sync is WORKING, as the sync round itself recorded it — a different
 * question from whether it is configured. A linked machine whose every round is
 * refused must not read as "active".
 */
export interface SyncHealth {
  state: "unknown" | "ok" | "failing";
  lastOkMs: number | null;
  lastFailMs: number | null;
  failsInARow: number;
  lastError: string;
}

export interface SyncStatus {
  linked: boolean;
  /** The account id the memory syncs under; empty when not linked. */
  account: string;
  /** Null from an engine too old to report it: then nothing is claimed either way. */
  health: SyncHealth | null;
}

export function parseSyncStatus(body: unknown): SyncStatus {
  const b = record(body);
  const h = b.health === undefined || b.health === null ? null : record(b.health);
  const state = str(h?.state);
  return {
    linked: b.linked === true,
    account: str(b.account),
    health: h
      ? {
          state: state === "ok" || state === "failing" ? state : "unknown",
          lastOkMs: optNum(h.last_ok_ms),
          lastFailMs: optNum(h.last_fail_ms),
          failsInARow: optNum(h.fails_in_a_row) ?? 0,
          lastError: str(h.last_error),
        }
      : null,
  };
}

export const fetchSyncStatus = async () => parseSyncStatus(await teamCall(ENGINE_API.account.syncStatus));

/** What stopping cloud sync did (`account.rs` `unlink_account_handler`). */
export interface StopSyncResult {
  /** False when the engine could not clear the sync credential: this device may still be syncing. */
  stopped: boolean;
  error: string;
  teamsUnbound: string[];
  /** Where the team keys were copied before being removed; empty when there was nothing to save. */
  recoveryCopy: string;
  /** Access tokens destroyed. NULL means revocation could not run — not the same as 0. */
  tokensRevoked: number | null;
}

export function parseStopSync(body: unknown): StopSyncResult {
  const b = record(body);
  // The engine answers 200 with `{error}` when it cannot clear the credential.
  const error = str(b.error);
  return {
    stopped: !error,
    error,
    teamsUnbound: Array.isArray(b.teams_unbound) ? b.teams_unbound.map(str).filter(Boolean) : [],
    recoveryCopy: str(b.recovery_copy),
    tokensRevoked: optNum(b.tokens_revoked),
  };
}

export const stopCloudSync = async () =>
  parseStopSync(await teamCall(ENGINE_API.account.unlink, { json: {} }));

/** What turning cloud sync on did (`account.rs` `link_account_handler`). */
export interface LinkResult {
  linked: boolean;
  /** Why not, in the engine's words; empty when linked. */
  error: string;
  account: string;
  email: string;
  note: string;
}

export function parseLink(body: unknown): LinkResult {
  const b = record(body);
  // The engine answers 200 with `{error}` when the account can't be read or linked.
  const error = str(b.error);
  return {
    linked: !error && b.linked === true,
    error: error || (b.linked === true ? "" : "The engine did not say it linked."),
    account: str(b.account),
    email: str(b.email),
    note: str(b.note),
  };
}

/**
 * Turns cloud sync on: the engine reads the account with the cloud sign-in's
 * access token, gets its own sync credential, and syncs under the account id.
 * The shell hands the token over (`cloud_session.rs` `cloud_link_engine`), so
 * it never passes through this window. The engine syncs to the server chosen
 * in Settings › Account › Memory server (`memoryServer.ts`).
 */
export const startCloudSync = async () =>
  parseLink(
    await invoke("cloud_link_engine", {
      base: memoryServer().gateway,
      engine: MEMORY_ENGINE_ORIGIN,
      linkPath: ENGINE_API.account.link,
    }),
  );

/**
 * What to say before stopping sync. It also unbinds every team and deletes
 * their keys, and a team key can be the only copy in existence. `null` teams =
 * the engine could not be asked, so no count is named rather than a reassuring
 * one invented. Returns null when there is nothing to warn about.
 */
export function stopSyncWarning(activeTeams: number | null): string | null {
  if (activeTeams === 0) return null;
  const what =
    activeTeams === null
      ? "This device's team keys may be removed"
      : `This will stop syncing ${activeTeams} team${activeTeams === 1 ? "" : "s"} and remove ${
          activeTeams === 1 ? "its key" : "their keys"
        } from this device`;
  return `${what}. A team key can be the only copy in existence. The engine writes a recovery copy first and tells you where.`;
}

/**
 * The sentence shown after stopping sync. A revocation that could not run is
 * said loudly and never shown as success: tokens it leaves behind keep working.
 */
export function stopSyncSummary(result: StopSyncResult): { ok: boolean; text: string } {
  if (!result.stopped) {
    return {
      ok: false,
      text: `Cloud sync could not be stopped — this device may still be syncing. (${result.error})`,
    };
  }
  const parts = ["Cloud sync stopped."];
  if (result.recoveryCopy) parts.push(`Your team keys were copied to ${result.recoveryCopy} before being removed.`);
  if (result.tokensRevoked === null) {
    parts.push(
      "Access tokens could NOT be revoked, so apps already signed in may still read this memory. Stop sync again once the engine is reachable.",
    );
  } else if (result.tokensRevoked > 0) {
    parts.push(
      `${result.tokensRevoked} access token${result.tokensRevoked === 1 ? "" : "s"} revoked — other apps signed in to this device are now signed out too.`,
    );
  }
  return { ok: result.tokensRevoked !== null, text: parts.join(" ") };
}

/* ── Embedding model ─────────────────────────────────────────────────────── */

export type EmbedMode = "local" | "api";

export interface EmbedSettings {
  mode: EmbedMode;
  /** Pinned by the operator through MEMORY_EMBED_MODE: shown, not changeable. */
  modeLocked: boolean;
  localAvailable: boolean;
  apiAvailable: boolean;
  /** Background embedding rows per minute, 0 = no limit; null from an engine without the setting. */
  pace: number | null;
}

export function parseEmbedSettings(body: unknown): EmbedSettings {
  const b = record(body);
  const settings = record(b.settings);
  return {
    mode: settings.mode === "api" ? "api" : "local",
    modeLocked: record(b.env_locks).mode === true,
    localAvailable: b.local_available === true,
    apiAvailable: b.api_available === true,
    pace: optNum(settings.backfill_rows_per_min),
  };
}

export const fetchEmbedSettings = async () => parseEmbedSettings(await teamCall(ENGINE_API.settings.embed));

export const saveEmbedMode = (mode: EmbedMode) => teamCall(ENGINE_API.settings.embed, { json: { mode } });

export const saveEmbedApiConfig = (apiUrl: string, apiKey: string, mode?: EmbedMode) =>
  teamCall(ENGINE_API.settings.embed, {
    json: mode ? { api_url: apiUrl, api_key: apiKey, mode } : { api_url: apiUrl, api_key: apiKey },
  });

export const saveEmbedPace = (rowsPerMin: number) =>
  teamCall(ENGINE_API.settings.embed, { json: { backfill_rows_per_min: rowsPerMin } });

/** A typed pace, or null when it is not a whole number from 0 to the engine's ceiling. */
export function parsePace(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return n <= MAX_EMBED_PACE ? n : null;
}
