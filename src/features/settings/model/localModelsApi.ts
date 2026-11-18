// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { ENGINE_API } from "../../../config/engineApi";
import { engineJson } from "../../memory/model/memoryEngine";
import {
  parseLocalModels,
  type EngineLocalModels,
  type LocalChoices,
  type SwitchModel,
} from "./localModels";

/*
 * What Settings › Local models calls: the engine's status and its re-read of the
 * settings (`ENGINE_API.voice.models`, `ENGINE_API.voice.modelsReplan`), and
 * Watchman's commands that save a choice and restart the engine
 * (`src-tauri/src/memory_engine/local_models.rs`). Used by
 * `ui/LocalModelsSettings.tsx`; parses with `localModels.ts`.
 */

/** `engineJson` throws "memory engine answered 404" for a route the engine lacks. */
const isMissingRoute = (reason: unknown) => reason instanceof Error && /\b404\b/.test(reason.message);

/** Where every model stands. An engine without the route has no models to report: an empty list. */
export async function fetchLocalModels(): Promise<EngineLocalModels> {
  try {
    return parseLocalModels(await engineJson(ENGINE_API.voice.models));
  } catch (reason) {
    if (isMissingRoute(reason)) return { models: [], restartNeeded: false };
    throw reason;
  }
}

/**
 * Asks the engine to read the settings again and restart its downloader; the
 * answer is the new status. Null from an engine that has no such route: it takes
 * the choice up when it next starts.
 */
export async function replanModels(): Promise<EngineLocalModels | null> {
  try {
    return parseLocalModels(await engineJson(ENGINE_API.voice.modelsReplan, { method: "POST" }));
  } catch (reason) {
    if (isMissingRoute(reason)) return null;
    throw reason;
  }
}

/** What the settings file chooses now, known before the engine answers. */
export function localChoices(): Promise<LocalChoices> {
  return invoke<LocalChoices>("local_models_choices");
}

/** Saves a choice into the settings file and the engine's setup file; resolves with the choices now in force. */
export function chooseLocalModel(model: SwitchModel, value: string): Promise<LocalChoices> {
  return invoke<LocalChoices>("local_models_choose", { model, value });
}

/** Stops the engine and starts it again, through Watchman's own engine start-up. */
export function restartEngine(): Promise<void> {
  return invoke<void>("local_models_restart_engine");
}
