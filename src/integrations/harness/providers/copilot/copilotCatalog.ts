// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { setHarnessModels } from "../../../../features/sessions/model/models";
import { modelsFromCopilotIds } from "./copilotProtocol";

/*
 * Copilot's model list: the models the owner's Copilot account can use, as Copilot itself last said (the owner,
 * 2026-11-19: "Copilot uses its own models"; `src-tauri/src/copilot_models.rs`, read from Copilot's own session log,
 * so it costs no request). `copilot help config` is not used: it lists every model Copilot knows, Claude's among
 * them, which the owner's plan refuses. No model is named in Watchman's code. Before Copilot has run once on Auto
 * there is no list yet, and the seed (`copilotSeed.ts`, Auto) stands.
 */

let inflight: Promise<void> | null = null;

export function refreshCopilotCatalog(): Promise<void> {
  if (inflight) return inflight;
  inflight = invoke<string[]>("copilot_available_models")
    .then((ids) => {
      const models = modelsFromCopilotIds(Array.isArray(ids) ? ids : []);
      if (models.length > 0) setHarnessModels("copilot", models);
    })
    .catch((error: unknown) => {
      console.debug("[watchman] copilot catalog", error);
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
