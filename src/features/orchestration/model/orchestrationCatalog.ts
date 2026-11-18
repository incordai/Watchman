// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { HARNESSES } from "../../sessions/model/session";
import { modelsFor } from "../../sessions/model/models";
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
 */
export function roleAsChoice(role: RoleChoice | null, catalog: (harness: HarnessId) => { id: string; nativeId?: string; name: string }[]): OrchestrationChoice | null {
  if (!role || !role.model) return null;
  const model = catalog(role.harness).find((entry) => entry.id === role.model || entry.nativeId === role.model);
  return model ? { harness: role.harness, model: model.id, name: model.name } : null;
}

/** Discover worker choices only when the user sends an orchestration request. */
export async function discoverOrchestrationSettings() {
  await probeHarnessAvailability();
  const installed = HARNESSES.filter(isHarnessAvailable);
  await refreshHarnessCatalogs(installed);
  // The owner's sub-agent limit, as the engine keeps it (gap 6 of orchestration-check.md): the card
  // starts there and offers no more. The engine's default when it cannot say.
  const limit = (await fetchSubagentLimit().catch(() => SUBAGENT_LIMIT_DEFAULT)).value;
  // The owner's roles (Settings › Agents › Orchestrator), as catalog entries the lead is told to use.
  const roles = roleChoices(installed);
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
