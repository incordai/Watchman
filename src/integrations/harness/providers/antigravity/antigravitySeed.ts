// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { AgentModel } from "../../../../features/sessions/model/models";

/**
 * The Antigravity (agy) models Watchman lists before `agy models` has answered
 * (`antigravityCatalog.ts`). Assembled by `core/seedModels.ts`.
 */
export const ANTIGRAVITY_SEED_MODELS: AgentModel[] = [
  {
    id: "antigravity:gemini-3.8-flash-high",
    harness: "antigravity",
    name: "Gemini 3.8 Flash (High)",
    nativeId: "gemini-3.8-flash-high",
  },
];
