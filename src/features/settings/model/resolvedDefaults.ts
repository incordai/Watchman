// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { modelEffortSetting, type AgentModel } from "../../sessions/model/models";

/*
 * NO PICKER SHOWS THE WORD "DEFAULT" FOR A MODEL OR AN EFFORT (the owner, 2026-11-21, binding): each shows what the default
 * IS, by name, resolved from the agent's catalog (`models.ts`), the owner's settings and `memory-engine.json`: "Opus · High",
 * "Sonnet · Low". The option keeps its stored value (an empty or "default" value still means "the default"); only its words
 * change.
 */

/** A catalog entry's CLI id, as the engine and the settings store it. */
export const cliModelId = (model: { id: string; nativeId?: string }): string => model.nativeId ?? model.id;

/**
 * The name of the model a default resolves to: the entry of `models` whose CLI or catalog id is `preferred`, else the first
 * of the list (the agent's own first model), else `unnamed`: never the word "Default", never blank.
 */
export function resolvedModelName(models: readonly Pick<AgentModel, "id" | "nativeId" | "name">[], preferred: string, unnamed: string): string {
  const found = models.find((model) => preferred !== "" && (cliModelId(model) === preferred || model.id === preferred));
  // A named default the list does not hold is said by its own name, never as the list's first model (the owner,
  // 2026-11-27: Z.ai picked, the planner showed another company's Opus).
  if (preferred !== "") return found?.name ?? preferred.split("::").pop() ?? preferred;
  return models[0]?.name ?? unnamed;
}

/**
 * The label of the effort a model's own default is: the model's effort setting's current level by name, else its first
 * level, else `none` (a model with no effort setting, or one not yet loaded): never "Model default", never blank.
 */
export function resolvedEffortLabel(model: AgentModel | undefined, none = "Standard"): string {
  const setting = model ? modelEffortSetting(model) : undefined;
  if (!setting) return none;
  return setting.options.find((option) => option.value === setting.value)?.label ?? setting.options[0]?.label ?? none;
}
