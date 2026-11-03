import { useSyncExternalStore } from "react";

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
 *   * Antigravity (agy) has no such control in its CLI, so it has no setting.
 * Kept on this machine (localStorage), read when a session starts.
 */

export type SubagentProvider = "claude" | "codex";

export const SUBAGENT_PROVIDERS: readonly SubagentProvider[] = ["claude", "codex"];

/** `model` empty: the provider's own default. */
export type SubagentPref = { enabled: boolean; model: string };

export const DEFAULT_SUBAGENT_PREF: SubagentPref = { enabled: true, model: "" };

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

/** A model name a CLI can take as one argument value: no spaces, quotes or newlines. */
function cleanModel(model: unknown): string {
  return typeof model === "string" && /^[A-Za-z0-9._:/@-]{1,120}$/.test(model.trim()) ? model.trim() : "";
}

const cache = new Map<SubagentProvider, SubagentPref>();

export function loadSubagentPref(provider: SubagentProvider): SubagentPref {
  const held = cache.get(provider);
  if (held) return held;
  const stored = readAll()[provider];
  const pref: SubagentPref = {
    enabled: typeof stored?.enabled === "boolean" ? stored.enabled : DEFAULT_SUBAGENT_PREF.enabled,
    model: cleanModel(stored?.model),
  };
  cache.set(provider, pref);
  return pref;
}

export function saveSubagentPref(provider: SubagentProvider, pref: SubagentPref): void {
  const next = { enabled: pref.enabled, model: cleanModel(pref.model) };
  const all = { ...readAll(), [provider]: next };
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(all));
  } catch {
    // Storage full or off: the choice holds for this run only.
  }
  cache.set(provider, next);
  globalThis.dispatchEvent?.(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void): () => void {
  globalThis.addEventListener?.(CHANGE_EVENT, onChange);
  return () => globalThis.removeEventListener?.(CHANGE_EVENT, onChange);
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
    ...(pref.enabled && pref.model ? { env: { CLAUDE_CODE_SUBAGENT_MODEL: pref.model } } : {}),
  };
}

/** The `-c` overrides Codex gets before `app-server` for `pref`. */
export function codexSubagentArgs(pref: SubagentPref): string[] {
  if (!pref.enabled) return ["-c", "features.multi_agent=false"];
  return pref.model ? ["-c", `agents.default_subagent_model=${pref.model}`] : [];
}
