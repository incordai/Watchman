// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { watchman } from "../../../../src-tauri/memory-engine.json";
import { CHAT_ONLY_HARNESSES, HARNESSES, type HarnessId } from "../../sessions/model/session";

/**
 * The one model Watchman's background jobs run on: session titles, worktree
 * branch names, commit messages and pull request text. `model` is a catalog
 * id (`sessions/model/models.ts` modelsFor), turned into the provider's own id
 * when a job runs (`integrations/harness/core/textHarness.ts`
 * pickBackgroundText). None chosen (`null`) keeps Watchman's automatic pick:
 * the session's agent, or the first installed one, on its own quick model;
 * only the session TITLE job has a default of its own, `titleModelDefault`.
 */
export type BackgroundModel = { harness: HarnessId; model: string };

/** The model session titles run on when the owner chose none, as memory-engine.json names it. */
export type TitleModelDefault = BackgroundModel & {
  /** How the settings say it: "Incord Mini, on this machine". */
  label: string;
};

/**
 * The session title job's default model, read from `watchman.title_model_default`
 * in `src-tauri/memory-engine.json` (the one settings file; nothing about it is
 * written in code). Titles only (the owner, 2026-11-10): commit messages, pull
 * request text and branch names have no default of their own. Null when the file
 * names none or names an agent Watchman does not know, so titles then keep the
 * automatic pick. Called by `textHarness.ts` backgroundTitleTarget, by
 * `BackgroundModelSetting.tsx` and by `automations/model/builtinSetups.ts`
 * jobsDefaultChoice.
 */
export function titleModelDefault(): TitleModelDefault | null {
  const { harness, model, label } = watchman.title_model_default;
  const known = [...HARNESSES, ...CHAT_ONLY_HARNESSES].find((id) => id === harness);
  if (!known || !model.trim()) return null;
  return { harness: known, model: model.trim(), label: label.trim() || model.trim() };
}

/**
 * The model a title is written on by `harness` when the default cannot write it: the
 * cheapest of that agent, as `watchman.title_model_default.fallback` names it in
 * `src-tauri/memory-engine.json` (the agent's own model id, by harness). Undefined
 * where the file names none for that agent, which then runs its own quick model.
 * Called by `textHarness.ts` titleFallbackTarget.
 */
export function titleFallbackModel(harness: HarnessId): string | undefined {
  const named: Record<string, unknown> = watchman.title_model_default.fallback;
  const model = named[harness];
  return typeof model === "string" && model.trim() ? model.trim() : undefined;
}

/**
 * The agents `watchman.title_model_default.fallback` names, in the file's order (claude, codex,
 * antigravity): the ones a title may go to, each on its cheapest model, when the agent before it
 * cannot write it (the owner, 2026-11-11: "if codex is out of money it will fall back to haiku").
 * Keys that are not a known agent (the `$comment`) are passed over. Called by `textHarness.ts`
 * titleBackupTargets.
 */
export function titleFallbackHarnesses(): HarnessId[] {
  const named = Object.keys(watchman.title_model_default.fallback);
  return named.flatMap((key) => HARNESSES.filter((id) => id === key));
}

const BACKGROUND_MODEL_KEY = "watchman.backgroundModel";

/** Fired on `window` when the background model is chosen or cleared. */
export const BACKGROUND_MODEL_CHANGE_EVENT = "watchman:background-model-change";

/**
 * The saved choice, or `null` for automatic. Called by `pickBackgroundText`
 * (textHarness.ts) for each job and by `BackgroundModelSetting.tsx`; reads
 * `localStorage` only. A stored value that is not a known agent and a model
 * reads as automatic.
 */
export function loadBackgroundModel(): BackgroundModel | null {
  try {
    const raw = localStorage.getItem(BACKGROUND_MODEL_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
    const { harness, model } = value as Record<string, unknown>;
    if (typeof model !== "string" || !model.trim()) return null;
    const known = HARNESSES.find((id) => id === harness);
    return known ? { harness: known, model } : null;
  } catch {
    return null;
  }
}

/**
 * Save the choice (`null` goes back to automatic) and tell subscribers.
 * Called by `BackgroundModelSetting.tsx`; writes `localStorage` and fires
 * `BACKGROUND_MODEL_CHANGE_EVENT`.
 */
export function saveBackgroundModel(value: BackgroundModel | null) {
  try {
    if (value) localStorage.setItem(BACKGROUND_MODEL_KEY, JSON.stringify(value));
    else localStorage.removeItem(BACKGROUND_MODEL_KEY);
  } catch {
    // private mode / quota: the choice lasts until the window closes
  }
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(BACKGROUND_MODEL_CHANGE_EVENT));
}

/** For `useSyncExternalStore` in `BackgroundModelSetting.tsx`; listens for `BACKGROUND_MODEL_CHANGE_EVENT`. */
export function subscribeBackgroundModel(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(BACKGROUND_MODEL_CHANGE_EVENT, onStoreChange);
  return () =>
    window.removeEventListener(BACKGROUND_MODEL_CHANGE_EVENT, onStoreChange);
}

/** The saved choice as one string, so `useSyncExternalStore` sees a stable snapshot. */
export function backgroundModelSnapshot(): string {
  const value = loadBackgroundModel();
  return `${value ? `${value.harness}\n${value.model}` : ""}\n${JSON.stringify(loadBackgroundModels())}\n${JSON.stringify(loadBackgroundEfforts())}`;
}

/*
 * EACH CLI'S OWN BACKGROUND MODEL (the owner, 2026-11-20: every model setting as the orchestrator's, a tab per CLI,
 * each keeping its own; a job runs on the CLI the user works with and takes that CLI's). Kept on this machine by the
 * agent's id; set in Settings › Agents (`AgentModelsSettings.tsx`), read by `textHarness.ts` pickBackgroundText. The
 * single choice above, from before, still counts as its own agent's entry until that agent has one of its own.
 */
const BACKGROUND_MODELS_KEY = "watchman.backgroundModels";

/** Each agent's chosen background model (a catalog id), by agent; an agent left out runs its own quick model. */
export function loadBackgroundModels(): Partial<Record<HarnessId, string>> {
  const out: Partial<Record<HarnessId, string>> = {};
  try {
    const raw = localStorage.getItem(BACKGROUND_MODELS_KEY);
    const value: unknown = raw ? JSON.parse(raw) : {};
    if (value && typeof value === "object") {
      for (const [harness, model] of Object.entries(value as Record<string, unknown>)) {
        // Local, this machine's own model, keeps its own choice like every CLI tab (the owner, 2026-11-20).
        const known = HARNESSES.find((id) => id === harness) ?? CHAT_ONLY_HARNESSES.find((id) => id === harness);
        if (known && typeof model === "string" && model.trim()) out[known] = model.trim();
      }
    }
  } catch {
    // No storage, or a value another version wrote: no agent has a choice.
  }
  const legacy = loadBackgroundModel();
  if (legacy && !out[legacy.harness]) out[legacy.harness] = legacy.model;
  return out;
}

/** The background model chosen for `harness` (a catalog id), or undefined for its own quick model. */
export function backgroundModelFor(harness: HarnessId): string | undefined {
  return loadBackgroundModels()[harness];
}

/** Save `harness`'s background model (`null`: its own quick model again) and tell subscribers. */
export function saveBackgroundModelFor(harness: HarnessId, model: string | null): void {
  const next = loadBackgroundModels();
  if (model?.trim()) next[harness] = model.trim();
  else delete next[harness];
  try {
    localStorage.setItem(BACKGROUND_MODELS_KEY, JSON.stringify(next));
    // The single choice from before is now this agent's entry (or cleared with it): never read twice.
    const legacy = loadBackgroundModel();
    if (legacy?.harness === harness) localStorage.removeItem(BACKGROUND_MODEL_KEY);
  } catch {
    // private mode / quota: the choice lasts until the window closes
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(BACKGROUND_MODEL_CHANGE_EVENT));
}

/*
 * EACH CLI'S OWN BACKGROUND EFFORT (the owner, 2026-11-20: every model setting has a model AND an effort, as the
 * orchestrator's; every background job defaults to the LOWEST effort the CLI takes). Kept beside the model, by agent id,
 * on this machine. An agent with none saved (every value saved before effort existed) runs the lowest effort its model
 * offers: `integrations/harness/core/backgroundEffort.ts` backgroundEffortFor does that reading and is what
 * `textHarness.ts` hands each CLI's text runner.
 */
const BACKGROUND_EFFORTS_KEY = "watchman.backgroundEfforts";

/** Each agent's chosen background effort (one plain word, as the CLIs name them), by agent; an agent left out runs the lowest. */
export function loadBackgroundEfforts(): Partial<Record<HarnessId, string>> {
  const out: Partial<Record<HarnessId, string>> = {};
  try {
    const raw = localStorage.getItem(BACKGROUND_EFFORTS_KEY);
    const value: unknown = raw ? JSON.parse(raw) : {};
    if (value && typeof value === "object") {
      for (const [harness, effort] of Object.entries(value as Record<string, unknown>)) {
        const known = HARNESSES.find((id) => id === harness) ?? CHAT_ONLY_HARNESSES.find((id) => id === harness);
        if (known && typeof effort === "string" && /^[a-z]{2,16}$/.test(effort.trim())) out[known] = effort.trim();
      }
    }
  } catch {
    // No storage, or a value another version wrote: no agent has a choice.
  }
  return out;
}

/** The background effort chosen for `harness`, or undefined for the lowest its model offers. */
export function savedBackgroundEffort(harness: HarnessId): string | undefined {
  return loadBackgroundEfforts()[harness];
}

/** Save `harness`'s background effort (`null`: the lowest again) and tell subscribers. */
export function saveBackgroundEffortFor(harness: HarnessId, effort: string | null): void {
  const next = loadBackgroundEfforts();
  if (effort?.trim()) next[harness] = effort.trim();
  else delete next[harness];
  try {
    localStorage.setItem(BACKGROUND_EFFORTS_KEY, JSON.stringify(next));
  } catch {
    // private mode / quota: the choice lasts until the window closes
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(BACKGROUND_MODEL_CHANGE_EVENT));
}
