// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
import {
  backgroundCatalogModel,
  backgroundEffortFor,
  backgroundEffortLevels,
} from "../../../integrations/harness/core/backgroundEffort";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { modelEffortSetting, modelsFor } from "../../sessions/model/models";
import { resolvedEffortLabel, resolvedModelName } from "../model/resolvedDefaults";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import {
  providerAccounts,
  supportsProviderAccounts,
} from "../../providers/model/providerAccounts";
import {
  setSlotProviderAccountId,
  slotProviderAccountId,
  slotProviderAccountsRevision,
  subscribeSlotProviderAccounts,
} from "../../providers/model/slotAccounts";
import { LOCAL_EFFORTS, LOCAL_TAB } from "./CliTabs";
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
    // The model's own effort, by name ("Medium"), never the word "default" (`resolvedDefaults.ts`).
    { value: DEFAULT, label: resolvedEffortLabel(found) },
    ...offered.map((choice) => ({ value: choice.value, label: choice.label })),
    ...(saved && !offered.some((choice) => choice.value === saved) ? [{ value: saved, label: saved }] : []),
  ];
}

/**
 * THE EFFORT PICKER OF EVERY BACKGROUND MODEL SETTING (the owner, 2026-11-20: every model setting is the
 * orchestrator's, a model AND an effort on every tab, and a background job defaults to the LOWEST effort). The levels
 * the chosen model offers on `harness` (Local: high thinks more, medium a little, low none; Copilot's Auto and Incode
 * take none, and say so), shown at `saved` or, with none saved, at the lowest (`backgroundEffort.ts` backgroundEffortFor,
 * the same reading the job's run makes). `modelId` is a catalog id; empty is the agent's own quick model. Used by the
 * job models page (`AgentModelsSettings.tsx`) and Research (`ResearchSettings.tsx`).
 */
export function BackgroundEffortSelect({
  label,
  harness,
  modelId,
  saved,
  onChange,
}: {
  label: string;
  harness: HarnessId;
  modelId: string;
  saved: string;
  onChange: (effort: string) => void;
}) {
  const options = backgroundEffortOptions(harness, modelId, saved);
  return (
    <Select
      label={label}
      value={backgroundEffortFor(harness, modelId || undefined, saved || null) ?? DEFAULT}
      options={options}
      onChange={(value) => onChange(value === DEFAULT ? "" : value)}
    />
  );
}

/**
 * The levels a background job on `harness` can run at, as the picker lists them: Local's three, else the chosen model's
 * own levels (no "Model default": a job runs at the lowest unless one is picked); with none to offer, the one reason why.
 */
export function backgroundEffortOptions(harness: HarnessId, modelId: string, saved: string): { value: string; label: string }[] {
  if (harness === LOCAL_TAB) return LOCAL_EFFORTS;
  const levels = backgroundEffortLevels(harness, modelId || undefined);
  if (levels.length === 0) {
    const why =
      harness === "copilot"
        ? "No effort (Auto takes none)"
        : harness === "incode"
          ? "Incode's levels are not read yet"
          : "Pick a model to set its effort";
    return [{ value: DEFAULT, label: why }];
  }
  const offered = jobEffortOptions(harness, backgroundCatalogModel(harness, modelId || undefined)?.id ?? "", saved).filter(
    (choice) => choice.value !== DEFAULT && levels.includes(choice.value),
  );
  return offered.length > 0 ? offered : levels.map((value) => ({ value, label: value }));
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
  useSyncExternalStore(
    subscribeSlotProviderAccounts,
    slotProviderAccountsRevision,
    slotProviderAccountsRevision,
  );
  const models = modelsFor(choice.harness);
  const name = label.toLowerCase();
  const jobSlot = `job:${id}`;
  const acctProvider = supportsProviderAccounts(choice.harness) ? choice.harness : null;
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
          // The model the agent runs on when none is chosen, by name (`resolvedDefaults.ts`), never the word "default".
          { value: DEFAULT, label: resolvedModelName(models, "", "this agent's own model") },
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
      {acctProvider ? (
        <Select
          label={`Account for ${name}`}
          value={slotProviderAccountId(jobSlot, acctProvider)}
          onChange={(accountId) => setSlotProviderAccountId(jobSlot, acctProvider, accountId)}
          options={providerAccounts(acctProvider).map((acct) => ({
            value: acct.id,
            label: acct.label,
          }))}
        />
      ) : null}
    </Row>
  );
}
