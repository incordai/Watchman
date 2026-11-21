// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { AgentModel } from "../../../../features/sessions/model/models";

/** Pi's one listed model: whichever the CLI is set to. Assembled by `core/seedModels.ts`. */
export const PI_SEED_MODELS: AgentModel[] = [
  {
    id: "pi:default",
    harness: "pi",
    // The model Pi is set to, until its catalog names it: never the word "Default" (the owner, 2026-11-21).
    name: "Pi's current model",
    nativeId: "",
  },
];
