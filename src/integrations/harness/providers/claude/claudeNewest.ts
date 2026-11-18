// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { AgentModel } from "../../../../features/sessions/model/models";
import { compareVersions } from "../../core/versionOrder";

/**
 * A Claude model's native id read as family, version and date: `claude-sonnet-5-5` is
 * sonnet 5.5, `claude-opus-4-8` opus 4.8, `claude-opus-5` opus 5 (so 5.5 is newer than 5, and
 * 5 newer than 4.8), and a dated id (`claude-opus-5-5-20260901`, also behind a provider prefix
 * such as `anthropic/`) is the same version with its date. A moving alias (`sonnet`) has no
 * version and reads as null. Used by `newestClaudeModel`.
 */
export function parseClaudeModelId(
  id: string,
): { family: string; version: [number, number]; date: number } | null {
  const match = /^(?:[a-z0-9-]+\/)?claude-([a-z]+)-(\d+)(?:[-.](\d{1,2}))?(?:-(\d{8}))?$/i.exec(id.trim());
  if (!match) return null;
  return {
    family: match[1]!.toLowerCase(),
    version: [Number(match[2]), Number(match[3] ?? 0)],
    date: Number(match[4] ?? 0),
  };
}

/**
 * The newest model of `family` (`"sonnet"`, `"haiku"`, `"opus"`) in `models`: the highest version,
 * and of one version the latest date. Null when none is listed with a version. Called through
 * `core/modelNewest.ts` `newestModelOf`.
 */
export function newestClaudeModel(family: string, models: readonly AgentModel[]): AgentModel | null {
  let best: { model: AgentModel; version: number[]; date: number } | null = null;
  for (const model of models) {
    const parsed = parseClaudeModelId(model.nativeId ?? "");
    if (!parsed || parsed.family !== family) continue;
    const newer =
      !best ||
      compareVersions(parsed.version, best.version) > 0 ||
      (compareVersions(parsed.version, best.version) === 0 && parsed.date > best.date);
    if (newer) best = { model, version: parsed.version, date: parsed.date };
  }
  return best?.model ?? null;
}
