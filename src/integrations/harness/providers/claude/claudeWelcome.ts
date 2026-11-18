// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { AgentModel } from "../../../../features/sessions/model/models";

/** Matches Opus 5.5 across catalog IDs (`opus-5-5`), names (`Opus 5.5`), and dated native IDs. */
export function isOpus55Model(model: AgentModel): boolean {
  return [model.id, model.nativeId, model.name].some(
    (value) =>
      value != null && /(^|[^a-z0-9])opus[\s-]?5[.-]5(?![0-9.])/i.test(value),
  );
}

/**
 * The welcome scene Claude's Opus 5.5 brings when it is picked ("opus"), else null. Set as
 * the Claude adapter's `modelWelcome` (`claudeAdapter.ts`) and read through
 * `core/registry.ts` `modelWelcomeKind` by `SessionPane.tsx`, so core knows no model name.
 */
export function claudeModelWelcome(model: AgentModel): string | null {
  return isOpus55Model(model) ? "opus" : null;
}
