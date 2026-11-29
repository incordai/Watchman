// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson } from "../../memory/model/memoryEngine";

/*
 * THE API SOURCES BESIDE THE CLIS (the owner, 2026-11-26: Z.ai, OpenRouter, the Anthropic API and Manthan get their own
 * tabs for every job, run through Incode). One per heading of Incode's API models with a key saved, as the engine lists
 * them (`GET /v1/memory/agents`, entries with `api: true`; engine `settings_api.rs` `get_agents`): its engine name
 * (`api:<heading id>`), its heading as the operator wrote it (`Z.ai API`), and its models (`<agent>::<model>` values).
 * Read once, again on `refreshApiSources` (a key saved in Settings › Providers). Used by `ui/CliTabs.tsx` (the tabs) and
 * `ui/AgentModelsSettings.tsx` (each job's model on a source).
 */

/** An API source's engine name starts with this. */
export const API_SOURCE_PREFIX = "api:";

export type ApiSourceTab = `api:${string}`;

export type ApiSource = {
  key: ApiSourceTab;
  title: string;
  /** `group`: the heading the engine lists a model under (the source's free models apart, the owner, 2026-11-27). */
  models: { value: string; label: string; group?: string; contextWindow?: number }[];
};

let sources: ApiSource[] = [];
let loaded: Promise<void> | null = null;
const listeners = new Set<() => void>();

export const isApiSource = (tab: string): tab is ApiSourceTab => tab.startsWith(API_SOURCE_PREFIX);

/** The API sources the engine listed, for `useSyncExternalStore`. */
export const apiSourcesSnapshot = (): ApiSource[] => sources;

export function subscribeApiSources(listener: () => void): () => void {
  listeners.add(listener);
  if (!loaded) void refreshApiSources();
  return () => listeners.delete(listener);
}

function readApiSourceModel(m: unknown): ApiSource["models"][number] | null {
  const model = m && typeof m === "object" ? (m as Record<string, unknown>) : {};
  const value = typeof model.value === "string" ? model.value.trim() : "";
  if (!value) return null;
  const group = typeof model.group === "string" && model.group.trim() ? model.group.trim() : undefined;
  const contextWindow =
    typeof model.context_window === "number" && Number.isFinite(model.context_window) && model.context_window > 0
      ? model.context_window
      : undefined;
  const label = typeof model.label === "string" && model.label.trim() ? model.label.trim() : value;
  return {
    value,
    label,
    ...(group ? { group } : {}),
    ...(contextWindow ? { contextWindow } : {}),
  };
}

function readSingleApiSource(entry: unknown): ApiSource | null {
  const rec = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
  const key = typeof rec.name === "string" ? rec.name.trim() : "";
  if (rec.api !== true || !isApiSource(key)) return null;
  const rawLabel = typeof rec.label === "string" && rec.label.trim() ? rec.label.trim() : key.slice(API_SOURCE_PREFIX.length);
  const title = shortHeading(rawLabel);
  const models = Array.isArray(rec.models)
    ? rec.models.flatMap((m) => {
        const parsed = readApiSourceModel(m);
        return parsed ? [parsed] : [];
      })
    : [];
  return { key, title, models };
}

/** The API sources in the engine's answer; anything unreadable is left out. */
export function readApiSources(value: unknown): ApiSource[] {
  const agents = value && typeof value === "object" ? (value as { agents?: unknown }).agents : undefined;
  if (!Array.isArray(agents)) return [];
  return agents.flatMap((entry): ApiSource[] => {
    const parsed = readSingleApiSource(entry);
    return parsed ? [parsed] : [];
  });
}

/** Ask the engine again; the tabs follow. A failure keeps what was listed. */
export function refreshApiSources(fetch: () => Promise<unknown> = () => engineJson(ENGINE_API.settings.agents)): Promise<void> {
  loaded = fetch().then(
    (value) => {
      sources = readApiSources(value);
      listeners.forEach((listener) => listener());
    },
    () => undefined,
  );
  return loaded;
}

/** The heading of the API source `key`, or its id when the engine has not listed it. */
export function apiSourceTitle(key: string): string {
  return sources.find((s) => s.key === key)?.title ?? key.slice(API_SOURCE_PREFIX.length);
}

/**
 * A service's or agent's heading by its main name only (the owner, 2026-11-27: "no long names"): a trailing "API" or
 * "CLI" goes ("Z.ai API" is "Z.ai", "Codex CLI" is "Codex"); a heading that is nothing but that word stays. Pure.
 */
export function shortHeading(heading: string): string {
  const trimmed = heading.trim();
  const short = trimmed.replace(/\s+(api|cli)$/i, "").trim();
  return short || trimmed;
}

/** Tests only. */
export function resetApiSources(): void {
  sources = [];
  loaded = null;
}
