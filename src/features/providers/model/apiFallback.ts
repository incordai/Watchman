// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";

/*
 * WHERE A FAILED API TURN GOES FIRST, AND MORE FREE API SERVICES (the owner, 2026-11-27: "when an API fails, fall back to
 * another API or a selected free API"; "a Free API section so we can add more free API resources, NVIDIA and others,
 * so it can fall back when every API is exhausted"). Both live in Incode's settings file, written by the native side
 * (src-tauri/src/incode_settings.rs): `api_fallback` (each `<route>` or `<route>::<model>`, the engine lists every API
 * model as exactly that, `apiSources.ts`), read by Incode's `agent::models::api_standby`; and `api_models`, where a new
 * service's key field then shows in Settings › Providers. Used by `ui/ApiFallbackSettings.tsx`.
 */

/** The fallback order as Incode's settings hold it. */
export const loadApiFallback = (): Promise<string[]> => invoke<string[]>("incode_api_fallback");

/** Save the fallback order; an entry naming no Incode service is refused there. */
export const saveApiFallback = (entries: string[]): Promise<void> => invoke<void>("incode_api_fallback_set", { entries });

/** One API service to add: its key is NOT here, only the name of the variable that will hold it. */
export type ApiService = { name: string; group: string; format: "openai" | "anthropic"; url: string; key_env: string; model: string };

/** Add a service; every field is checked there. */
export const addApiService = (service: ApiService): Promise<void> => invoke<void>("incode_api_service_add", { service });

/**
 * Each API service's sub-agent model, by Incode's route name (`""`: the route's own model serves its sub-agents; the
 * owner, 2026-11-27: sub-agents have every API model too). Read and set in Settings › Agents › Sub-agents.
 */
export const loadSubModels = (): Promise<Record<string, string>> => invoke<Record<string, string>>("incode_sub_models");

/** Set one route's sub-agent model, its id without the route (`glm-5.3-flash`); `""` clears it. */
export const saveSubModel = (route: string, model: string): Promise<void> => invoke<void>("incode_sub_model_set", { route, model });

/** `list` with `entry` added at the end, once. Pure. */
export function withEntry(list: readonly string[], entry: string): string[] {
  const value = entry.trim();
  return !value || list.includes(value) ? [...list] : [...list, value];
}

/** `list` with the entry at `index` moved one place by `step` (-1 up, 1 down), unchanged at either end. Pure. */
export function moved(list: readonly string[], index: number, step: -1 | 1): string[] {
  const to = index + step;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return [...list];
  const next = [...list];
  [next[index], next[to]] = [next[to]!, next[index]!];
  return next;
}
