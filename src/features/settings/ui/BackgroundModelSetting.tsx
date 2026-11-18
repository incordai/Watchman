// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState, useSyncExternalStore } from "react";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import { fetchJobs, type JobsRunsOn } from "../../memory/model/backgroundAgents";
import { titlesRunOn } from "../../automations/model/builtinSetups";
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
import { settingsModelPattern } from "../../sessions/model/modelWords";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import {
  backgroundModelSnapshot,
  loadBackgroundModel,
  saveBackgroundModel,
  subscribeBackgroundModel,
  titleModelDefault,
} from "../model/backgroundModel";
import { Group, Row, Select } from "./settingsControls";

const AUTOMATIC = "automatic";

/**
 * What the screen says titles are written on. What the ENGINE says it runs (`runsOn`, `title_job.rs`
 * runs_on) when it has answered: the agents it uses on the models its live list names, or its own local
 * model only where it says it runs it. Before it has answered, or when it says nothing, the settings
 * file's default is named only where the engine can run it now (`defaultReady`); else no model is named
 * (the owner's 8 GB Mac, 2026-11-12: "Titles: Incord Mini" where the engine said it had no local model).
 */
export function titlesSentence(runsOn: JobsRunsOn | null, defaultLabel: string | null, defaultReady: boolean): string {
  const known = titlesRunOn(runsOn);
  const tail = "The other jobs: Automatic, each on its agent's own quick model.";
  if (known !== null) {
    const localFirst = runsOn?.kind === "engine" || runsOn?.kind === "engine_then_agents";
    return `Titles: ${known}${localFirst ? ", and a title it cannot write is written by the session's agent on its cheapest model" : ""}. ${tail}`;
  }
  if (defaultLabel && defaultReady) {
    return `Titles: ${defaultLabel}, and a title it cannot write is written by the session's agent on its cheapest model. ${tail}`;
  }
  return `Titles: written on the model the engine picks for this machine, which this screen has not been told yet. ${tail}`;
}

/** Words that mark a provider's small, fast model: the natural pick for background jobs (`watchman.background_quick_model_words` in memory-engine.json). */
const QUICK_MODEL = settingsModelPattern("background_quick_model_words");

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
 * text, or Automatic (each job on its agent's own quick model, as before) —
 * except session titles, which Automatic writes on the engine's own local model,
 * "Titles: Incord Mini, on this machine" (the owner, 2026-11-10: titles only;
 * memory-engine.json `watchman.title_model_default`, read by `backgroundModel.ts`
 * titleModelDefault), with the session's own agent where that cannot run.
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
  // What titles run on when none is chosen (memory-engine.json), and whether it can run now.
  const titles = titleModelDefault();
  const defaultReady = titles !== null && isHarnessAvailable(titles.harness);
  // What the engine itself says titles run on, asked once; null until it answers, or when it says nothing.
  const [runsOn, setRunsOn] = useState<JobsRunsOn | null>(null);
  useEffect(() => {
    let alive = true;
    fetchJobs().then(
      (state) => {
        if (alive) setRunsOn(state.runsOn);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, []);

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
            ? `${HARNESS_TITLE[chosen.harness]} is not installed, so each job runs on its agent's own quick model${
                defaultReady && titles ? `, and titles on ${titles.label},` : ""
              } until it is.`
            : titles
              ? `Writes session titles, worktree branch names, commit messages and pull request text. ${titlesSentence(runsOn, titles.label, defaultReady)}`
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
