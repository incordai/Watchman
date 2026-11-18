// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { ENGINE_API } from "../../../../config/engineApi";
import { appLog } from "../../../../shared/appLog";
import { engineJson, record } from "../../../memory/model/memoryEngine";
import type { ResearchSettings } from "./researchSettings";
import type { QuotaPeriod } from "./webLimits";
import { WEB_PROVIDER_IDS, type WebProviderId, type WebSearchChoice } from "./webProviders";

/*
 * Settings › Research, kept in step with the memory engine, which serves research to Insi, every agent and
 * Watchman even with Watchman closed (the owner, 2026-11-17). Two halves:
 *   - the choices, not secret, from here: which web search runs and which paid providers may go past their free
 *     quota (`POST /v1/memory/research/settings`; the engine counts each paid search and enforces the quota);
 *   - the keys and the connectors' access, copied by Watchman's Rust (`src-tauri/src/research_engine.rs`
 *     `research_engine_sync`) from the credential store into the engine's research store. This side hands it
 *     the picked connectors' ids only: a key never passes through here.
 * Run when Settings › Research changes or a key is saved or removed, and once when Watchman starts.
 */

/** What the Rust copy did, by name only (never a value). */
export type SyncReport = { saved: string[]; removed: string[]; left: string[] };

/** One provider's searches, as the engine counts them. */
export type ProviderUsage = { day_count: number; month_count: number; total: number };
export type EngineUsage = Partial<Record<WebProviderId, ProviderUsage>>;

export type SyncDeps = {
  /** Asks the engine (memoryEngine.ts `engineJson`). */
  engine: (path: string, init?: { json?: unknown }) => Promise<unknown>;
  /** Watchman's Rust copy of the keys and access. */
  sync: (args: { githubConnectorId: string | null; xConnectorId: string | null }) => Promise<SyncReport>;
};

const DEFAULT_DEPS: SyncDeps = {
  engine: (path, init) => engineJson(path, init),
  sync: (args) => invoke<SyncReport>("research_engine_sync", args),
};

/** The choices the engine keeps: the web search chosen, and the providers allowed past their free quota. */
export function engineChoices(settings: ResearchSettings): { web_search: WebSearchChoice; allow_paid: WebProviderId[] } {
  return { web_search: settings.webSearch, allow_paid: WEB_PROVIDER_IDS.filter((id) => settings.allowPaid[id] === true) };
}

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Sends the choices and has the keys and access copied; both halves run, and a failure of either is thrown after. */
export async function syncResearchToEngine(settings: ResearchSettings, deps: SyncDeps = DEFAULT_DEPS): Promise<SyncReport> {
  const [choices, copied] = await Promise.allSettled([
    deps.engine(ENGINE_API.researchSettings, { json: engineChoices(settings) }),
    deps.sync({ githubConnectorId: settings.connectors.github ?? null, xConnectorId: settings.connectors.x ?? null }),
  ]);
  const failed = [
    ...(choices.status === "rejected" ? [`research settings: ${reason(choices.reason)}`] : []),
    ...(copied.status === "rejected" ? [`research keys: ${reason(copied.reason)}`] : []),
  ];
  if (failed.length) throw new Error(`Couldn't bring the memory engine up to date (${failed.join("; ")})`);
  return (copied as PromiseFulfilledResult<SyncReport>).value;
}

/** Each paid provider's searches as the engine counts them (`GET /v1/memory/research/settings`). */
export async function engineUsage(deps: Pick<SyncDeps, "engine"> = DEFAULT_DEPS): Promise<EngineUsage> {
  const usage = record(record(await deps.engine(ENGINE_API.researchSettings)).usage);
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
  const out: EngineUsage = {};
  for (const id of WEB_PROVIDER_IDS) {
    const raw = usage[id];
    if (!raw || typeof raw !== "object") continue;
    const u = record(raw);
    out[id] = { day_count: n(u.day_count), month_count: n(u.month_count), total: n(u.total) };
  }
  return out;
}

/** How many searches of the free quota's period the engine has counted. */
export function usedOf(usage: ProviderUsage | undefined, per: QuotaPeriod): number {
  if (!usage) return 0;
  return per === "day" ? usage.day_count : per === "month" ? usage.month_count : usage.total;
}

const START_TRIES = 4;
const START_RETRY_MS = 30_000;

/**
 * The sync when Watchman starts, retried a few times while the engine is still starting; what it could not do is
 * logged (by name, never a value), not shown: the owner has not touched anything yet.
 */
export function syncResearchAtStart(load: () => ResearchSettings, deps: SyncDeps = DEFAULT_DEPS, tries = START_TRIES): void {
  syncResearchToEngine(load(), deps).then(
    (report) => {
      if (report.left.length) appLog("research.sync", `left as the engine had them: ${report.left.join("; ")}`);
    },
    (e: unknown) => {
      if (tries > 1) setTimeout(() => syncResearchAtStart(load, deps, tries - 1), START_RETRY_MS);
      else appLog("research.sync", reason(e));
    },
  );
}
