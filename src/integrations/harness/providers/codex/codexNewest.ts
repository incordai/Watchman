// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { AgentModel } from "../../../../features/sessions/model/models";
import { compareVersions } from "../../core/versionOrder";

/**
 * A Codex model's native id read as version, family and date: `gpt-6.1-sol` is sol 6.1,
 * `gpt-6-luna` luna 6 and `gpt-5.6-luna` luna 5.6 (so 6.1 > 6 > 5.6), and a dated id
 * (`gpt-6-luna-2026-11-01` or `…-20261101`, also behind a provider prefix) is the same version
 * with its date. Null for an id of another shape. Used by `newestCodexModel`.
 */
export function parseCodexModelId(
  id: string,
): { family: string; version: number[]; date: number } | null {
  const match = /^(?:[a-z0-9-]+\/)?gpt-(\d+(?:\.\d+)*)-([a-z]+)(?:-(\d{4}-\d{2}-\d{2}|\d{8}))?$/i.exec(id.trim());
  if (!match) return null;
  return {
    family: match[2]!.toLowerCase(),
    version: match[1]!.split(".").map(Number),
    date: Number((match[3] ?? "0").replace(/-/g, "")),
  };
}

/**
 * The newest model of `family` (`"luna"`, `"sol"`) in `models`: the highest version, and of one
 * version the latest date. Null when none is listed. Called through `core/modelNewest.ts`
 * `newestModelOf`.
 */
export function newestCodexModel(family: string, models: readonly AgentModel[]): AgentModel | null {
  let best: { model: AgentModel; version: number[]; date: number } | null = null;
  for (const model of models) {
    const parsed = parseCodexModelId(model.nativeId ?? "");
    if (!parsed || parsed.family !== family) continue;
    const order = best ? compareVersions(parsed.version, best.version) : 1;
    if (order > 0 || (order === 0 && best !== null && parsed.date > best.date)) {
      best = { model, version: parsed.version, date: parsed.date };
    }
  }
  return best?.model ?? null;
}
