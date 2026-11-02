import { useEffect, useSyncExternalStore } from "react";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import {
  getHarnessAvailabilitySnapshot,
  isHarnessAvailable,
  subscribeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { TEXT_HARNESSES } from "../../../integrations/harness/core/textHarness";
import {
  getModelSnapshot,
  hasLiveCatalog,
  modelsFor,
  resolveModel,
  subscribeModels,
} from "../../sessions/model/models";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import {
  backgroundModelSnapshot,
  loadBackgroundModel,
  saveBackgroundModel,
  subscribeBackgroundModel,
} from "../model/backgroundModel";
import { Group, Row, Select } from "./settingsControls";

const AUTOMATIC = "automatic";

/** Words that mark a provider's small, fast model: the natural pick for background jobs. */
const QUICK_MODEL = /haiku|mini|flash|lite|fast|luna/i;

/**
 * The model a newly chosen agent starts on: its small, fast one when its
 * catalog has one, else its first. Called by `BackgroundModelSetting` when
 * the agent changes; reads `modelsFor`.
 */
export function quickModelFor(harness: HarnessId): string | null {
  const models = modelsFor(harness);
  const quick = models.find((model) =>
    QUICK_MODEL.test(`${model.nativeId ?? ""} ${model.name} ${model.id}`),
  );
  return (quick ?? models[0])?.id ?? null;
}

/**
 * Settings › Providers › Background model: the one model Watchman uses for
 * session titles, worktree branch names, commit messages and pull request
 * text, or Automatic (each job on its agent's own quick model, as before).
 * Shown by `ProvidersPage.tsx`; reads and saves the choice through
 * `backgroundModel.ts`, which `textHarness.ts` pickBackgroundText reads for
 * every job. Lists only the agents that can write that text
 * (`TEXT_HARNESSES`) and are installed, plus the chosen one if it is not.
 */
export function BackgroundModelSetting() {
  useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  useSyncExternalStore(
    subscribeHarnessAvailability,
    getHarnessAvailabilitySnapshot,
    getHarnessAvailabilitySnapshot,
  );
  useSyncExternalStore(
    subscribeBackgroundModel,
    backgroundModelSnapshot,
    backgroundModelSnapshot,
  );
  const chosen = loadBackgroundModel();
  const harness = chosen?.harness;

  useEffect(() => {
    if (!harness || !isHarnessAvailable(harness) || hasLiveCatalog(harness))
      return;
    void refreshHarnessCatalogs([harness]);
  }, [harness]);

  const agents = TEXT_HARNESSES.filter(
    (id) => isHarnessAvailable(id) || id === harness,
  );
  const models = harness ? modelsFor(harness) : [];
  const current =
    chosen && models.length > 0 ? resolveModel(chosen.harness, chosen.model) : null;

  const onAgent = (value: string) => {
    const next = agents.find((id) => id === value);
    if (!next) {
      saveBackgroundModel(null);
      return;
    }
    const model = quickModelFor(next);
    saveBackgroundModel(model ? { harness: next, model } : null);
  };

  return (
    <Group title="Background model">
      <Row
        id="background-model"
        label="Model for background jobs"
        description={
          chosen && !isHarnessAvailable(chosen.harness)
            ? `${HARNESS_TITLE[chosen.harness]} is not installed, so each job runs on its agent's own quick model until it is.`
            : "Writes session titles, worktree branch names, commit messages and pull request text. Automatic uses each session's agent on its own quick model."
        }
      >
        <Select
          label="Agent for background jobs"
          value={harness ?? AUTOMATIC}
          onChange={onAgent}
          options={[
            { value: AUTOMATIC, label: "Automatic" },
            ...agents.map((id) => ({
              value: id,
              label: HARNESS_TITLE[id],
              icon: <HarnessIcon harness={id} className="size-3.5 shrink-0" />,
            })),
          ]}
        />
        {chosen && current ? (
          <Select
            label="Model for background jobs"
            value={current.id}
            onChange={(model) =>
              saveBackgroundModel({ harness: chosen.harness, model })
            }
            onOpen={() => {
              if (isHarnessAvailable(chosen.harness))
                void refreshHarnessCatalogs([chosen.harness], { force: true });
            }}
            options={models.map((item) => ({ value: item.id, label: item.name }))}
          />
        ) : null}
      </Row>
    </Group>
  );
}
