// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { AgentModel } from "../../../../features/sessions/model/models";

/**
 * The memory engine's own model, offered by the Chat window and by session titles
 * (`localText.ts`, `localJobs.ts`). Assembled by `core/seedModels.ts`.
 */
export const LOCAL_SEED_MODELS: AgentModel[] = [
  {
    id: "local:incord-mini",
    harness: "local",
    name: "Incord Mini 2B",
    nativeId: "incord-mini",
  },
];
