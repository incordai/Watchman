// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
import { ENGINE_API } from "../../../config/engineApi";
import { engineJson } from "../../memory/model/memoryEngine";
import { appLog } from "../../../shared/appLog";
import { HARNESS_TITLE, HARNESSES, type HarnessId } from "../../sessions/model/session";

/*
 * THE ACTIVE CLI (the owner, 2026-11-22): the last CLI the owner picks in ANY session or chat composer is the CLI every
 * background job uses: the proxy, the auditor, titles, research, Insi, side questions, background jobs, orchestrator roles,
 * each on that CLI's saved models (`memory-engine.json` and Settings › Agents), so nothing is changed by hand in each place.
 * It is kept on this machine and told to the engine (`POST /v1/memory/settings/active-cli`), whose jobs follow it
 * (`audit::followed_agent`, the titles' `active_first`). Settings shows every row that follows it by the CLI's own name,
 * never "Default" (`useActiveCli`, `activeCliName`).
 *
 * Only a PICK counts: the composer's model picker and its shortcut (`Composer.tsx`), the chat page's (`ChatPage.tsx`), the quick
 * composer's. What Watchman changes by itself (an orchestration's lead, a handoff) never does, and nor does a picker in
 * Settings, which chooses a setting, not a CLI to work with. `local` is the engine's own model, not a CLI.
 */

const KEY = "watchman.activeCli";
const listeners = new Set<() => void>();

/** A harness a background job can run on: every one but the engine's own local model. */
const isCli = (harness: string): harness is HarnessId => harness !== "local" && (HARNESSES as readonly string[]).includes(harness);

/** The active CLI, or null before the owner has picked one. */
export function activeCli(): HarnessId | null {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    return raw && isCli(raw) ? raw : null;
  } catch {
    return null;
  }
}

/** The active CLI's own name ("Codex"), or null. */
export function activeCliName(): string | null {
  const cli = activeCli();
  return cli ? HARNESS_TITLE[cli] : null;
}

/** What the engine is told, so a failed call can be tried again at the next pick or start. */
let told: HarnessId | null = null;

/** Tells the engine which CLI the jobs follow; the answer is the log's, never the owner's (a pick must not wait on it). */
export function syncActiveCliToEngine(cli: HarnessId | null = activeCli()): void {
  if (!cli || told === cli) return;
  told = cli;
  engineJson(ENGINE_API.settings.activeCli, { json: { cli } }).catch((error: unknown) => {
    told = null;
    appLog("settings.active_cli", `sync failed cli=${cli}: ${error instanceof Error ? error.message : String(error)}`);
  });
}

/**
 * The owner picked `harness` in a composer: it is the active CLI now. A harness that is no CLI (`local`) and a pick of the one
 * already active change nothing. Logged as `settings.active_cli`, so a change can be read from the log.
 */
export function setActiveCli(harness: HarnessId): void {
  if (!isCli(harness) || activeCli() === harness) return;
  const before = activeCli();
  try {
    globalThis.localStorage?.setItem(KEY, harness);
  } catch {
    // private mode / quota: the engine still hears of it below
  }
  appLog("settings.active_cli", `from=${before ?? "none"} to=${harness}`);
  for (const listener of listeners) listener();
  syncActiveCliToEngine(harness);
}

export function subscribeActiveCli(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The active CLI, kept current while a component is on screen. */
export function useActiveCli(): HarnessId | null {
  return useSyncExternalStore(subscribeActiveCli, activeCli, () => null);
}
