// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
import { watchman } from "../../../../src-tauri/memory-engine.json";
import { cleanEffort, cleanModel, tierModel } from "../../providers/model/subagentPrefs";
import { getModelSnapshot, modelEffortSetting, type AgentModel } from "./models";
import { apiLevelModel, incodeRunsOn } from "../../providers/model/apiServiceTiers";
import { incodeModelValue } from "../../providers/model/incodeFollow";
import type { HarnessId } from "./session";

/*
 * The model and effort a `/btw` side question starts on (the owner, 2026-11-07:
 * a setting of its own for Claude and Codex; Antigravity too, parity row 7,
 * 2026-11-17). A side question is a chat beside
 * the conversation, not coding, so by default it runs on the cheap model at LOW
 * effort (the owner, 2026-11-11; it was high) (`memory-engine.json` `watchman.btw_defaults`, the one settings
 * file), not on the session's own model. The owner's choice in Settings ›
 * Providers › Side questions wins over the file, and the model picked in the
 * `/btw` sheet wins for that question. Other agents keep asking on the turn's
 * own model.
 *
 * Read by `ui/BtwSheet.tsx` (`useBtwConversation`: the model and effort a new
 * side thread starts on) and `app/hooks/useBtwThreads.ts` (`onBtwSubmit`: a
 * question sent with no model, as voice asks one). Set in
 * `settings/ui/BtwSettings.tsx`. Kept on this machine (localStorage), like the
 * sub-agent choices beside it (`providers/model/subagentPrefs.ts`).
 */

/**
 * Incode too (the owner, 2026-11-27: side questions have every agent's models): its list holds every CLI's models and
 * every API service's with a saved key, so a side question beside an Incode turn can ask on any of them. The settings
 * file names no Incode row, so with nothing chosen it asks on the turn's own model.
 */
export type BtwProvider = "claude" | "codex" | "antigravity" | "incode";

export const BTW_PROVIDERS: readonly BtwProvider[] = ["claude", "codex", "antigravity", "incode"];

/** Whether `harness` has a `/btw` model of its own. */
export function btwModelChoice(harness: HarnessId | undefined): harness is BtwProvider {
  return harness !== undefined && (BTW_PROVIDERS as readonly HarnessId[]).includes(harness);
}

/** `model` and `effort` empty: the settings file's default. */
export type BtwPref = { model: string; effort: string };

const EMPTY: BtwPref = { model: "", effort: "" };
const KEY = "watchman.btw";
const CHANGE_EVENT = "watchman:btwchange";

function readAll(): Partial<Record<BtwProvider, BtwPref>> {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? (parsed as Partial<Record<BtwProvider, BtwPref>>) : {};
  } catch {
    return {};
  }
}

/**
 * What the settings file names for `provider`'s side questions; the model is the newest of its
 * family, resolved against the provider's live list (`subagentPrefs.ts` `tierModel`).
 */
export function defaultBtwChoice(provider: BtwProvider): BtwPref {
  // Incode: the reader model of the service it runs on (the owner's table, 2026-11-27), or the followed CLI's own row.
  if (provider === "incode") return incodeBtwChoice();
  const row = (watchman.btw_defaults as Record<string, { model?: unknown; effort?: unknown } | string>)[provider];
  if (!row || typeof row === "string") return EMPTY;
  return { model: tierModel(provider, row.model), effort: cleanEffort(row.effort) };
}

/**
 * A side question on Incode with nothing chosen: on an API service, that service's `reader` model at low effort
 * (`apiServiceTiers.ts`); on a CLI Incode follows, that CLI's own side-question row as Incode's model value; none else.
 */
function incodeBtwChoice(): BtwPref {
  const on = incodeRunsOn();
  if (!on) return EMPTY;
  if (!on.cli) return { model: apiLevelModel(on.route, "reader", on.picked), effort: "low" };
  if (!btwModelChoice(on.cli) || on.cli === "incode") return EMPTY;
  const own = defaultBtwChoice(on.cli);
  const value = own.model ? incodeModelValue(on.cli, own.model) : null;
  return value ? { model: value, effort: own.effort } : EMPTY;
}

/** The owner's own choice, as saved: empty fields mean the settings file's. */
export function savedBtwPref(provider: BtwProvider): BtwPref {
  const stored = readAll()[provider];
  return { model: cleanModel(stored?.model), effort: cleanEffort(stored?.effort) };
}

/** What `loadBtwPref` held, and the model-list version it was worked out against (a newest-of-family default depends on the list). */
const cache = new Map<BtwProvider, { listVersion: number; pref: BtwPref }>();

/** What a side question on `provider` starts on: the owner's choice, else the settings file's. */
export function loadBtwPref(provider: BtwProvider): BtwPref {
  const held = cache.get(provider);
  if (held && held.listVersion === getModelSnapshot()) return held.pref;
  const saved = savedBtwPref(provider);
  const fallback = defaultBtwChoice(provider);
  const pref = { model: saved.model || fallback.model, effort: saved.effort || fallback.effort };
  cache.set(provider, { listVersion: getModelSnapshot(), pref });
  return pref;
}

export function saveBtwPref(provider: BtwProvider, pref: BtwPref): void {
  const next = { model: cleanModel(pref.model), effort: cleanEffort(pref.effort) };
  const all = { ...readAll(), [provider]: next };
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(all));
  } catch {
    // Storage full or off: the choice holds for this run only.
  }
  cache.delete(provider);
  globalThis.dispatchEvent?.(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void): () => void {
  globalThis.addEventListener?.(CHANGE_EVENT, onChange);
  return () => globalThis.removeEventListener?.(CHANGE_EVENT, onChange);
}

/** The owner's saved choice for the Settings page (empty: the file's default). */
export function useSavedBtwPref(provider: BtwProvider): BtwPref {
  return useSyncExternalStore(
    subscribe,
    () => savedBtwPrefCached(provider),
    () => EMPTY,
  );
}

const savedCache = new Map<BtwProvider, { raw: string; pref: BtwPref }>();
/** `savedBtwPref`, the same object while the stored text is unchanged (a stable snapshot). */
function savedBtwPrefCached(provider: BtwProvider): BtwPref {
  let raw = "";
  try {
    raw = globalThis.localStorage?.getItem(KEY) ?? "";
  } catch {
    raw = "";
  }
  const held = savedCache.get(provider);
  if (held && held.raw === raw) return held.pref;
  const pref = savedBtwPref(provider);
  savedCache.set(provider, { raw, pref });
  return pref;
}

/** The model a side question on `harness` starts on; "" where it asks on the turn's own model. */
export function btwStartModel(harness: HarnessId | undefined): string {
  return btwModelChoice(harness) ? loadBtwPref(harness).model : "";
}

/**
 * `settings` with the side questions' effort for `harness` set on `model`'s own effort setting,
 * when the model offers that level; unchanged otherwise (a model with no effort, or another agent).
 */
export function withBtwEffort(
  harness: HarnessId | undefined,
  model: AgentModel,
  settings: Record<string, string>,
): Record<string, string> {
  if (!btwModelChoice(harness)) return settings;
  const effort = loadBtwPref(harness).effort;
  const setting = modelEffortSetting(model);
  if (!effort || !setting || !setting.options.some((option) => option.value === effort)) return settings;
  return { ...settings, [setting.id]: effort };
}
