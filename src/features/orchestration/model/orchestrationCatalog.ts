// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { HARNESSES } from "../../sessions/model/session";
import { modelEffortSetting, modelsFor, type AgentModel } from "../../sessions/model/models";
import {
  isHarnessAvailable,
  probeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { validateOrchestrationSettings, type OrchestrationChoice } from "./orchestrationPlan";
import { roleChoices, type RoleChoice } from "./orchestratorRoles";
import { SUBAGENT_LIMIT_DEFAULT, fetchSubagentLimit } from "../../settings/model/subagentLimit";
import type { HarnessId } from "../../sessions/model/session";

/**
 * A role's model as an entry of the catalog the lead picks from: the role keeps the id the agent's CLI takes (a
 * native id, or Claude's family alias), the catalog its own id, so the model is matched on either. Null when the
 * catalog lists no such model.
 *
 * The role's effort rides with it (the owner, 2026-11-19), twice: as `effort` for the card to show, and as the model's
 * own effort setting (`modelSettings`, keyed `effort`, `reasoningEffort`, `thinking`, … as `modelEffortSetting` names
 * it), which the engine gives each task on the role's model and the worker's session starts with
 * (`engineOrchestrator.ts`). A model with no effort setting carries only `effort`.
 */
export function roleAsChoice(
  role: RoleChoice | null,
  catalog: (harness: HarnessId) => Pick<AgentModel, "id" | "nativeId" | "name" | "settings">[],
): OrchestrationChoice | null {
  if (!role || !role.model) return null;
  const model = catalog(role.harness).find((entry) => entry.id === role.model || entry.nativeId === role.model);
  if (!model) return null;
  const setting = role.effort ? modelEffortSetting(model as AgentModel) : undefined;
  return {
    harness: role.harness,
    model: model.id,
    name: model.name,
    ...(role.effort ? { effort: role.effort } : {}),
    ...(setting ? { modelSettings: { [setting.id]: role.effort } } : {}),
  };
}

/**
 * Discover worker choices only when the user sends an orchestration request. `lead`: the agent the lead runs on,
 * whose own setup of the roles the card takes (the owner, 2026-11-19: each CLI keeps its own).
 */
export async function discoverOrchestrationSettings(lead: HarnessId | null = null) {
  await probeHarnessAvailability();
  const installed = HARNESSES.filter(isHarnessAvailable);
  await refreshHarnessCatalogs(installed);
  // The owner's sub-agent limit, as the engine keeps it (gap 6 of orchestration-check.md): the card
  // starts there and offers no more. The engine's default when it cannot say.
  const limit = (await fetchSubagentLimit().catch(() => SUBAGENT_LIMIT_DEFAULT)).value;
  // The owner's roles for this lead (Settings › Agents › Orchestrator), as catalog entries the lead is told to use.
  const roles = roleChoices(installed, lead);
  return validateOrchestrationSettings({
    maxWorkers: limit,
    workerLimit: limit,
    choices: installed
      .filter(isHarnessAvailable)
      .flatMap((harness) =>
        modelsFor(harness).map(({ id, name }) => ({
          harness,
          model: id,
          name,
        })),
      ),
    roles: {
      builder: roleAsChoice(roles.builder, modelsFor),
      reader: roleAsChoice(roles.reader, modelsFor),
    },
  });
}
