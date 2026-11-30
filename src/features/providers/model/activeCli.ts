// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
import { ENGINE_API } from "../../../config/engineApi";
import { engineJson } from "../../memory/model/memoryEngine";
import { appLog } from "../../../shared/appLog";
import { HARNESS_TITLE, HARNESSES, type HarnessId } from "../../sessions/model/session";
import { modelsFor } from "../../sessions/model/models";
import { cliModelId } from "../../settings/model/resolvedDefaults";

/*
 * THE ACTIVE CLI (the owner, 2026-11-22; isolated from Chat on 2026-11-29): the last CLI the owner picks in a SESSION
 * composer (`Composer.tsx` with `syncActiveCli !== false`, or `QuickModelSelector.tsx`) is the CLI every background job
 * uses: the proxy, the auditor, titles, research, Insi, side questions, background jobs, orchestrator roles, each on that
 * CLI's saved models (`memory-engine.json` and Settings › Agents). Picking a model in the Chat window (`ChatPage.tsx`,
 * `ProxyChat`, `TeamChat`) NEVER changes `activeCli`, and Session picks never move Chat's model.
 *
 * Only a session PICK counts: the session composer's model picker and the quick composer's. What Watchman changes by
 * itself (an orchestration's lead, a handoff) never does, and nor does Chat or a picker in Settings. `local` and `api`
 * (Chat-only direct API replies) are not session CLIs.
 */

const KEY = "watchman.activeCli";
/** The model picked with the active CLI, as that CLI's model id (the owner, 2026-11-27: every job follows it unless pinned). */
const MODEL_KEY = "watchman.activeModel";
const listeners = new Set<() => void>();

/** A harness a background job can run on: every session CLI (never `local` or Chat-only `api`). */
const isCli = (harness: string): harness is HarnessId =>
  harness !== "local" && harness !== "api" && (HARNESSES as readonly string[]).includes(harness);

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

/** The model picked with the active CLI, as that CLI's model id, or null when the pick named none. */
export function activeModel(): string | null {
  try {
    return globalThis.localStorage?.getItem(MODEL_KEY) || null;
  } catch {
    return null;
  }
}

/**
 * A picked model as the engine and the job rows store it: the catalog entry's CLI id (`resolvedDefaults.ts` `cliModelId`),
 * else the id as given. Null for none.
 */
function engineModelId(harness: HarnessId, model: string | undefined): string | null {
  const id = model?.trim();
  if (!id) return null;
  const listed = modelsFor(harness).find((entry) => entry.id === id || cliModelId(entry) === id);
  return listed ? cliModelId(listed) : id;
}

/** What the engine is told, so a failed call can be tried again at the next pick or start. */
let told: string | null = null;

/**
 * Tells the engine which CLI, and which model, the jobs follow; the answer is the log's, never the owner's (a pick must not
 * wait on it).
 */
export function syncActiveCliToEngine(cli: HarnessId | null = activeCli(), model: string | null = activeModel()): void {
  const said = `${cli}|${model ?? ""}`;
  if (!cli || told === said) return;
  told = said;
  engineJson(ENGINE_API.settings.activeCli, { json: { cli, ...(model ? { model } : {}) } }).catch((error: unknown) => {
    told = null;
    appLog("settings.active_cli", `sync failed cli=${cli}: ${error instanceof Error ? error.message : String(error)}`);
  });
}

/**
 * The owner picked `harness` (and `model`, a catalog id) in a composer: they are the active CLI and model now, which every job
 * not pinned to a model follows (the owner, 2026-11-27: a switch to a Z.ai model moves every job to Z.ai). A harness that is
 * no CLI (`local`) and a pick of what is already active change nothing. Logged as `settings.active_cli`, so a change can be
 * read from the log.
 */
export function setActiveCli(harness: HarnessId, model?: string): void {
  if (!isCli(harness)) return;
  const id = engineModelId(harness, model);
  const before = activeCli();
  if (before === harness && activeModel() === id) return;
  try {
    globalThis.localStorage?.setItem(KEY, harness);
    if (id) globalThis.localStorage?.setItem(MODEL_KEY, id);
    else globalThis.localStorage?.removeItem(MODEL_KEY);
  } catch {
    // private mode / quota: the engine still hears of it below
  }
  appLog("settings.active_cli", `from=${before ?? "none"} to=${harness}${id ? ` model=${id}` : ""}`);
  for (const listener of listeners) listener();
  syncActiveCliToEngine(harness, id);
}

let hydrated = false;

/** When localStorage starts empty, adopt the active CLI and model the engine already holds. */
export function hydrateActiveCliFromEngine(
  fetchActive: () => Promise<unknown> = () => engineJson(ENGINE_API.settings.activeCli),
): Promise<void> {
  if (hydrated || activeCli() !== null) return Promise.resolve();
  hydrated = true;
  return fetchActive().then(
    (value) => {
      if (activeCli() !== null || !value || typeof value !== "object") return;
      const rec = value as Record<string, unknown>;
      const rawCli = typeof rec.cli === "string" ? rec.cli.trim() : "";
      const mapped = rawCli === "agy" ? "antigravity" : rawCli;
      if (!isCli(mapped)) return;
      const rawModel = typeof rec.model === "string" && rec.model.trim() ? rec.model.trim() : null;
      told = `${mapped}|${rawModel ?? ""}`;
      try {
        globalThis.localStorage?.setItem(KEY, mapped);
        if (rawModel) globalThis.localStorage?.setItem(MODEL_KEY, rawModel);
      } catch {
        return;
      }
      for (const listener of listeners) listener();
    },
    () => {
      hydrated = false;
    },
  );
}

/**
 * Topic: session active CLI
 * Subscribe to `activeCli` changes, hydrating once from the engine outside Vitest when localStorage is empty.
 */
export function subscribeActiveCli(listener: () => void): () => void {
  listeners.add(listener);
  const inVitest =
    (import.meta as { env?: { VITEST?: unknown; MODE?: string } }).env?.VITEST ||
    (import.meta as { env?: { MODE?: string } }).env?.MODE === "test" ||
    Boolean((globalThis as { process?: { env?: { VITEST?: string } } }).process?.env?.VITEST);
  if (!inVitest && !hydrated && activeCli() === null) {
    void hydrateActiveCliFromEngine();
  }
  return () => listeners.delete(listener);
}

/** The model picked with the active CLI, kept current while a component is on screen. */
export function useActiveModel(): string | null {
  return useSyncExternalStore(subscribeActiveCli, activeModel, () => null);
}

/** The active CLI, kept current while a component is on screen. */
export function useActiveCli(): HarnessId | null {
  return useSyncExternalStore(subscribeActiveCli, activeCli, () => null);
}
