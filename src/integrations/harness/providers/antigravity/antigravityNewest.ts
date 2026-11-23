// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { AgentModel } from "../../../../features/sessions/model/models";
import { compareVersions } from "../../core/versionOrder";

/**
 * An agy model's native id read as version, family and reasoning level: `gemini-3.8-flash-low`
 * is flash 3.8 at level low, `gemini-3.8-flash` (the grouped model, its levels a setting) the
 * same with none, and 3.8 is newer than 3.1. Null for an id of another shape (agy also lists
 * other makers' models). Used by `newestAntigravityModel`.
 */
export function parseAntigravityModelId(
  id: string,
): { family: string; version: number[]; level: string | null } | null {
  // Gemini 4's families (neon, argon, hydrogen) and its xhigh level (`agy models`, 2026-11-23). The Orchestrator models
  // (`gemini-pro-orchestrator-neon`) carry no version, so they are never a family's newest.
  const match = /^gemini-(\d+(?:\.\d+)*)-([a-z]+)(?:-(xhigh|high|medium|low|max))?$/i.exec(id.trim());
  if (!match) return null;
  return {
    family: match[2]!.toLowerCase(),
    version: match[1]!.split(".").map(Number),
    level: match[3]?.toLowerCase() ?? null,
  };
}

/**
 * The newest model of `family` (`"flash"`, `"pro"`) in `models`: the highest version; of one
 * version, the grouped model (levels as a setting) ahead of a single level. Null when none is
 * listed. Called through `core/modelNewest.ts` `newestModelOf`.
 */
export function newestAntigravityModel(family: string, models: readonly AgentModel[]): AgentModel | null {
  let best: { model: AgentModel; version: number[]; grouped: boolean } | null = null;
  for (const model of models) {
    const parsed = parseAntigravityModelId(model.nativeId ?? "");
    if (!parsed || parsed.family !== family) continue;
    const grouped = parsed.level === null;
    const order = best ? compareVersions(parsed.version, best.version) : 1;
    if (order > 0 || (order === 0 && best !== null && grouped && !best.grouped)) {
      best = { model, version: parsed.version, grouped };
    }
  }
  return best?.model ?? null;
}

/**
 * The launch id of `model` at agy's lowest reasoning level, the cheapest: `gemini-3.8-flash-low`
 * for the grouped `gemini-3.8-flash` (its levels a setting) and for a single level such as
 * `gemini-3.8-flash-high`; the model's own id where it has no level to lower. Called through
 * `core/modelNewest.ts` `cheapestLaunchId`.
 */
export function cheapestAntigravityLaunchId(model: AgentModel): string {
  const id = model.nativeId ?? "";
  const parsed = parseAntigravityModelId(id);
  if (!parsed) return id;
  if (parsed.level !== null) return id.replace(/-(xhigh|high|medium|low|max)$/i, "-low");
  const levels = model.settings?.find((setting) => setting.id === "effort")?.options.map((option) => option.value) ?? [];
  return levels.includes("low") ? `${id}-low` : id;
}
