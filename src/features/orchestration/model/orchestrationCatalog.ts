import { HARNESSES } from "../../sessions/model/session";
import { modelsFor } from "../../sessions/model/models";
import {
  isHarnessAvailable,
  probeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { validateOrchestrationSettings } from "./orchestrationPlan";
import { SUBAGENT_LIMIT_DEFAULT, fetchSubagentLimit } from "../../settings/model/subagentLimit";

/** Discover worker choices only when the user sends an orchestration request. */
export async function discoverOrchestrationSettings() {
  await probeHarnessAvailability();
  const installed = HARNESSES.filter(isHarnessAvailable);
  await refreshHarnessCatalogs(installed);
  // The owner's sub-agent limit, as the engine keeps it (gap 6 of orchestration-check.md): the card
  // starts there and offers no more. The engine's default when it cannot say.
  const limit = (await fetchSubagentLimit().catch(() => SUBAGENT_LIMIT_DEFAULT)).value;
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
  });
}
