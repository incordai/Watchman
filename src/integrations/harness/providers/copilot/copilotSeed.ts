// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { AgentModel } from "../../../../features/sessions/model/models";

/**
 * Copilot's model before its list is read (`copilotCatalog.ts`): Auto, Copilot's own choice (`--model auto`). No model
 * is named here; the CLI's own list replaces this once read. Assembled by `core/seedModels.ts`.
 */
export const COPILOT_SEED_MODELS: AgentModel[] = [
  {
    id: "copilot:auto",
    harness: "copilot",
    name: "Auto",
    nativeId: "auto",
  },
];
