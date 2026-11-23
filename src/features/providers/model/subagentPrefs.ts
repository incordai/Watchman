// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
import { watchman } from "../../../../src-tauri/memory-engine.json";
import { resolveSpecNative } from "../../../integrations/harness/core/modelNewest";
import { getModelSnapshot, modelsFor, subscribeModels } from "../../sessions/model/models";
import type { HarnessId } from "../../sessions/model/session";

const subagent_defaults = watchman.subagent_defaults;

/*
 * Subagents, per provider (the owner, 2026-11-03: "all providers should have
 * subagents on/off and the model they use"; Settings › Providers). Each CLI's
 * own control, verified against its help and docs on that date:
 *   * Claude Code: off = the Agent tool denied (`permissions.deny`); the model
 *     = `CLAUDE_CODE_SUBAGENT_MODEL` (the default for subagents, teammates and
 *     workflow agents not given one), both in the `--settings` Watchman passes
 *     on every launch (`claude.ts` buildClaudeSessionArgs);
 *   * Codex: off = `-c features.multi_agent=false`; the model =
 *     `-c agents.default_subagent_model=<model>` (an explicit spawn model still
 *     wins), before `app-server` (`codex.ts`);
 *   * effort (the owner, 2026-11-03: "add the mode high low medium as per the
 *     model"): Claude `CLAUDE_CODE_SUBAGENT_EFFORT`, Codex
 *     `-c agents.default_subagent_reasoning_effort=<effort>` (both read from
 *     the CLIs' own binaries: claude 2.1.317, codex-cli 0.165.0). Claude's applies only because every launch also
 *     clears a level forced in the user's own settings (`claudeProtocol.ts` WATCHMAN_DECIDES_EFFORT, 2026-11-22);
 *     without that, a `CLAUDE_CODE_EFFORT_LEVEL` there wins over the sub-agents' effort;
 *   * Antigravity (agy 1.4.12) has subagents but no switch, model or effort of
 *     their own: they run on the session's model and effort, a
 *     `permissions.deny` rule does not stop them and `--settings` refuses
 *     hooks (tried). Off is `INCORD_SUBAGENTS=off` on the agy process
 *     (`child.ts` spawnChild -> `harness.rs` harness_spawn), which the engine's
 *     agy pre-tool hook reads and refuses `invoke_subagent` and
 *     `define_subagent` on (engine `cli/subagent_switch.rs`).
 * Kept on this machine (localStorage), read when a session starts.
 */

export type SubagentProvider = "claude" | "codex" | "antigravity";

export const SUBAGENT_PROVIDERS: readonly SubagentProvider[] = ["claude", "codex", "antigravity"];

/** Providers whose subagents can be given their own model and effort. */
export function subagentModelChoice(provider: SubagentProvider): boolean {
  return provider !== "antigravity";
}

/** `model` and `effort` empty: the provider's own default. */
export type SubagentPref = { enabled: boolean; model: string; effort: string };

export const DEFAULT_SUBAGENT_PREF: SubagentPref = { enabled: true, model: "", effort: "" };

const KEY = "watchman.subagents";
const CHANGE_EVENT = "watchman:subagentschange";

function readAll(): Partial<Record<SubagentProvider, SubagentPref>> {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? (parsed as Partial<Record<SubagentProvider, SubagentPref>>) : {};
  } catch {
    return {};
  }
}

/** A model name a CLI can take as one argument value: no spaces, quotes or newlines. Also `btwPrefs.ts`. */
export function cleanModel(model: unknown): string {
  return typeof model === "string" && /^[A-Za-z0-9._:/@-]{1,120}$/.test(model.trim()) ? model.trim() : "";
}

/** An effort level as the CLIs name them (`low`, `xhigh`, ...): one plain word. Also `btwPrefs.ts`. */
export function cleanEffort(effort: unknown): string {
  return typeof effort === "string" && /^[a-z]{2,16}$/.test(effort.trim()) ? effort.trim() : "";
}

/** What `loadSubagentPref` held, and the model-list version it was worked out against (a newest-of-family default depends on the list). */
const cache = new Map<SubagentProvider, { listVersion: number; pref: SubagentPref }>();

/**
 * A settings-file model entry (`watchman.subagent_defaults`, `read_only`, `btw_defaults`) as the
 * CLI is given it: `"newest:<family>"` becomes the native id of that family's newest model in
 * `harness`'s live list (empty where it lists none: the CLI's own default); a plain entry,
 * Claude's family alias such as `sonnet` included, goes on as it is. Also `btwPrefs.ts`.
 */
export function tierModel(harness: string, raw: unknown): string {
  const id = harness as HarnessId;
  return resolveSpecNative(id, cleanModel(raw), modelsFor(id));
}

/**
 * The model and effort a provider's sub-agents get when the owner chose none
 * (`memory-engine.json` `watchman.subagent_defaults`, the one settings file; the model is the newest
 * of its family, see `tierModel`). agy's sub-agents run on the session's model, so it has no
 * sub-agent default here.
 */
export function defaultSubagentChoice(provider: SubagentProvider): { model: string; effort: string } {
  if (!subagentModelChoice(provider)) return { model: "", effort: "" };
  const row = (subagent_defaults as Record<string, { model?: unknown; effort?: unknown } | string>)[provider];
  if (!row || typeof row === "string") return { model: "", effort: "" };
  return { model: tierModel(provider, row.model), effort: cleanEffort(row.effort) };
}

/**
 * The research and read-only tier for `harness` (`watchman.subagent_defaults.read_only`, the one
 * settings file; the owner, 2026-11-07: a fast model at high effort for reading and looking up; the
 * model is the newest of its family, see `tierModel`). Read by chat's Research mode
 * (`chat/model/research.ts` `workerModel`); the engine writes the same entry into the reading agents'
 * own files. Empty where the file names none.
 */
export function readOnlyDefault(harness: string): { model: string; effort: string } {
  const row = (subagent_defaults.read_only as Record<string, { model?: unknown; effort?: unknown } | string>)[harness];
  if (!row || typeof row === "string") return { model: "", effort: "" };
  return { model: tierModel(harness, row.model), effort: cleanEffort(row.effort) };
}

/**
 * The model and effort a short text job (a session title, a commit message, a side question) runs
 * on for `harness` (`watchman.subagent_defaults.text`, the one settings file; the owner,
 * 2026-11-10: low effort for short jobs, where the research tier above stays at high; the model
 * is the newest of its family, see `tierModel`). Read by `providers/codex/codexText.ts`. Empty
 * where the file names none.
 */
export function textDefault(harness: string): { model: string; effort: string } {
  const row = (subagent_defaults.text as Record<string, { model?: unknown; effort?: unknown } | string>)[harness];
  if (!row || typeof row === "string") return { model: "", effort: "" };
  return { model: tierModel(harness, row.model), effort: cleanEffort(row.effort) };
}

export function loadSubagentPref(provider: SubagentProvider): SubagentPref {
  const held = cache.get(provider);
  if (held && held.listVersion === getModelSnapshot()) return held.pref;
  const stored = readAll()[provider];
  const fallback = defaultSubagentChoice(provider);
  const pref: SubagentPref = {
    enabled: typeof stored?.enabled === "boolean" ? stored.enabled : DEFAULT_SUBAGENT_PREF.enabled,
    model: cleanModel(stored?.model) || fallback.model,
    effort: cleanEffort(stored?.effort) || fallback.effort,
  };
  cache.set(provider, { listVersion: getModelSnapshot(), pref });
  return pref;
}

export function saveSubagentPref(provider: SubagentProvider, pref: SubagentPref): void {
  const next = { enabled: pref.enabled, model: cleanModel(pref.model), effort: cleanEffort(pref.effort) };
  const all = { ...readAll(), [provider]: next };
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(all));
  } catch {
    // Storage full or off: the choice holds for this run only.
  }
  // What a session starts with: a model or effort left empty is the settings file's default.
  const fallback = defaultSubagentChoice(provider);
  cache.set(provider, {
    listVersion: getModelSnapshot(),
    pref: { ...next, model: next.model || fallback.model, effort: next.effort || fallback.effort },
  });
  globalThis.dispatchEvent?.(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void): () => void {
  globalThis.addEventListener?.(CHANGE_EVENT, onChange);
  // A newest-of-family default follows the model list when it arrives.
  const unsubscribeModels = subscribeModels(onChange);
  return () => {
    globalThis.removeEventListener?.(CHANGE_EVENT, onChange);
    unsubscribeModels();
  };
}

export function useSubagentPref(provider: SubagentProvider): SubagentPref {
  return useSyncExternalStore(subscribe, () => loadSubagentPref(provider), () => DEFAULT_SUBAGENT_PREF);
}

/** What Claude Code's `--settings` gets for `pref`; nothing for the defaults. */
export function claudeSubagentSettings(pref: SubagentPref): {
  permissions?: { deny: string[] };
  env?: Record<string, string>;
} {
  return {
    ...(pref.enabled ? {} : { permissions: { deny: ["Agent"] } }),
    ...(pref.enabled && (pref.model || pref.effort)
      ? {
          env: {
            ...(pref.model ? { CLAUDE_CODE_SUBAGENT_MODEL: pref.model } : {}),
            ...(pref.effort ? { CLAUDE_CODE_SUBAGENT_EFFORT: pref.effort } : {}),
          },
        }
      : {}),
  };
}

/** The `-c` overrides Codex gets before `app-server` for `pref`. */
export function codexSubagentArgs(pref: SubagentPref): string[] {
  if (!pref.enabled) return ["-c", "features.multi_agent=false"];
  return [
    ...(pref.model ? ["-c", `agents.default_subagent_model=${pref.model}`] : []),
    ...(pref.effort ? ["-c", `agents.default_subagent_reasoning_effort=${pref.effort}`] : []),
  ];
}

/**
 * The extra `spawnChild` argument agy gets for `pref`, spread into the call:
 * none while subagents are on (the spawn is as it always was), and
 * `{subagentsOff: true}` when off, which `harness.rs` turns into
 * `INCORD_SUBAGENTS=off`.
 */
export function agySpawnOptions(pref: SubagentPref): [] | [{ subagentsOff: true }] {
  return pref.enabled ? [] : [{ subagentsOff: true }];
}
