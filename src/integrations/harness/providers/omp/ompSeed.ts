// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { AgentModel } from "../../../../features/sessions/model/models";

/** Oh My Pi's one listed model: whichever the CLI is set to. Assembled by `core/seedModels.ts`. */
export const OMP_SEED_MODELS: AgentModel[] = [
  {
    id: "omp:default",
    harness: "omp",
    // The model Oh My Pi is set to, until its catalog names it: never the word "Default" (the owner, 2026-11-21).
    name: "Oh My Pi's current model",
    nativeId: "",
  },
];
