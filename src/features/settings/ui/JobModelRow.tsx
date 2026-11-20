// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { modelEffortSetting, modelsFor } from "../../sessions/model/models";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import { Row, Select } from "./settingsControls";

/*
 * ONE ROW FOR A JOB'S MODEL (the owner, 2026-11-19: "every place we have model selection shows every company with its
 * model and its effort, side by side, as the orchestrator does"): the agent, the model of that agent's live list, and
 * the effort that model offers, as three selects. Used on Settings › Agents for the jobs whose model the engine keeps
 * (the auditor, `AuditorModelSetting.tsx`); the orchestrator's roles are drawn the same way
 * (`OrchestratorRolesSettings.tsx`).
 */

/** A job's choice: its agent, the model's catalogue id (empty: the agent's own default), and the effort ("": the model's). */
export type JobChoice = { harness: HarnessId; model: string; effort: string };

const DEFAULT = "default";

/** The efforts `model` (a catalogue id on `harness`) offers, with the model's own default first and a saved one kept. */
export function jobEffortOptions(harness: HarnessId, model: string, saved: string): { value: string; label: string }[] {
  const found = modelsFor(harness).find((m) => m.id === model);
  const offered = (found ? modelEffortSetting(found)?.options : undefined) ?? [];
  return [
    { value: DEFAULT, label: "Model default" },
    ...offered.map((choice) => ({ value: choice.value, label: choice.label })),
    ...(saved && !offered.some((choice) => choice.value === saved) ? [{ value: saved, label: saved }] : []),
  ];
}

export function JobModelRow({
  id,
  label,
  description,
  agents,
  choice,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  /** The agents this job can run on, installed ones only, in the order to offer them. */
  agents: readonly HarnessId[];
  choice: JobChoice;
  /** A new choice: a new agent comes with that agent's default model and no effort of its own. */
  onChange: (next: JobChoice) => void;
}) {
  const models = modelsFor(choice.harness);
  const name = label.toLowerCase();
  return (
    <Row id={id} label={label} description={description}>
      <Select
        label={`Agent for ${name}`}
        value={choice.harness}
        options={agents.map((harness) => ({
          value: harness,
          label: HARNESS_TITLE[harness],
          icon: <HarnessIcon harness={harness} className="size-3.5 shrink-0" />,
        }))}
        onChange={(value) => {
          const harness = agents.find((agent) => agent === value);
          if (harness && harness !== choice.harness) onChange({ harness, model: "", effort: "" });
        }}
      />
      <Select
        label={`Model for ${name}`}
        value={choice.model || DEFAULT}
        onOpen={() => void refreshHarnessCatalogs([choice.harness], { force: true })}
        options={[
          { value: DEFAULT, label: "Agent's default" },
          ...models.map((model) => ({ value: model.id, label: model.name })),
          // A saved model the list no longer has still shows as chosen.
          ...(choice.model && !models.some((model) => model.id === choice.model) ? [{ value: choice.model, label: choice.model }] : []),
        ]}
        onChange={(value) => onChange({ ...choice, model: value === DEFAULT ? "" : value })}
      />
      <Select
        label={`Effort for ${name}`}
        value={choice.effort || DEFAULT}
        options={jobEffortOptions(choice.harness, choice.model, choice.effort)}
        onChange={(value) => onChange({ ...choice, effort: value === DEFAULT ? "" : value })}
      />
    </Row>
  );
}
