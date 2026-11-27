// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useSyncExternalStore } from "react";
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import {
  CliTabsRow,
  LOCAL_TAB,
  MANTHAN_PENDING,
  MANTHAN_TAB,
  NOT_AVAILABLE_OPTIONS,
  notAvailable,
  tabAvailable,
  tabTitle,
  useInstalledClis,
  useShownCli,
} from "./CliTabs";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import {
  defaultModelId,
  getModelSnapshot,
  modelEffortSetting,
  modelsFor,
  subscribeModels,
  type AgentModel,
} from "../../sessions/model/models";
import { HARNESS_TITLE } from "../../sessions/model/session";
import { resolvedEffortLabel, resolvedModelName } from "../model/resolvedDefaults";
import {
  saveSubagentPref,
  SUBAGENT_PROVIDERS,
  subagentModelChoice,
  useSubagentPref,
  type SubagentProvider,
} from "../../providers/model/subagentPrefs";
import { Group, Row, Select, Toggle } from "./settingsControls";

const DEFAULT = "default";

/** The id a CLI takes for `model`: its own (native) id when the catalog has one. */
function cliModelId(model: { id: string; nativeId?: string }): string {
  return model.nativeId ?? model.id;
}

/**
 * The effort levels the subagents' model offers (`modelEffortSetting`): the
 * chosen model's, or the provider default model's when none is chosen. A
 * saved level the model does not offer still shows as chosen.
 */
export function subagentEffortOptions(
  models: AgentModel[],
  chosenModel: string,
  defaultId: string,
  savedEffort: string,
): { value: string; label: string }[] {
  const model =
    models.find((m) => cliModelId(m) === chosenModel) ??
    models.find((m) => m.id === defaultId || cliModelId(m) === defaultId) ??
    models[0];
  const offered = (model ? modelEffortSetting(model)?.options : undefined) ?? [];
  return [
    // The model's own effort, by name, never the word "default" (`resolvedDefaults.ts`).
    { value: DEFAULT, label: resolvedEffortLabel(model) },
    ...offered.map((choice) => ({ value: choice.value, label: choice.label })),
    ...(savedEffort && !offered.some((choice) => choice.value === savedEffort)
      ? [{ value: savedEffort, label: savedEffort }]
      : []),
  ];
}

function describe(provider: SubagentProvider, title: string, enabled: boolean, pref: { model: string; effort: string }): string {
  if (!isHarnessAvailable(provider)) return `${title} is not installed; this applies once it is.`;
  const after = "Applies to sessions started after a change.";
  if (!enabled) return `${title} does every task itself, with no subagents. ${after}`;
  if (!subagentModelChoice(provider)) {
    return `${title} may hand parts of a task to subagents. They use the session's own model and effort: ${title} has no separate setting for them. ${after}`;
  }
  const model = pref.model ? "the model chosen here" : "its own usual model";
  const effort = pref.effort ? `at ${pref.effort} effort` : "at the model's own effort";
  return `${title} may hand parts of a task to subagents, on ${model} ${effort}. ${after}`;
}

function ProviderSubagents({ provider }: { provider: SubagentProvider }) {
  const pref = useSubagentPref(provider);
  const models = modelsFor(provider);
  const title = HARNESS_TITLE[provider];
  const choose = subagentModelChoice(provider);
  return (
    <Row
      // One tab shows at a time (`SubagentSettings`), so the row has one id the settings search finds.
      id="subagents"
      label={`${title} subagents`}
      description={describe(provider, title, pref.enabled, pref)}
    >
      <Toggle
        label={`${title} subagents`}
        on={pref.enabled}
        onChange={(enabled) => saveSubagentPref(provider, { ...pref, enabled })}
      />
      {/* Model, then effort: the order every model setting has (the owner, 2026-11-27: one kind of setting everywhere). */}
      {pref.enabled && choose ? (
        <Select
          label={`Model for ${title} subagents`}
          value={pref.model || DEFAULT}
          onChange={(value) => saveSubagentPref(provider, { ...pref, model: value === DEFAULT ? "" : value })}
          onOpen={() => {
            if (isHarnessAvailable(provider)) void refreshHarnessCatalogs([provider], { force: true });
          }}
          options={[
            // The model the provider runs on when none is chosen, by name (`resolvedDefaults.ts`), never "default".
            { value: DEFAULT, label: resolvedModelName(models, "", "this agent's own model") },
            ...models.map((model) => ({ value: cliModelId(model), label: model.name })),
            // A saved model the catalog no longer lists still shows as chosen.
            ...(pref.model && !models.some((model) => cliModelId(model) === pref.model)
              ? [{ value: pref.model, label: pref.model }]
              : []),
          ]}
        />
      ) : null}
      {pref.enabled && choose ? (
        <Select
          label={`Effort for ${title} subagents`}
          value={pref.effort || DEFAULT}
          onChange={(value) => saveSubagentPref(provider, { ...pref, effort: value === DEFAULT ? "" : value })}
          options={subagentEffortOptions(models, pref.model, defaultModelId(provider), pref.effort)}
        />
      ) : null}
    </Row>
  );
}

/**
 * Settings › Providers › Subagents (the owner, 2026-11-03): for each agent
 * that has subagents, whether it may use them, on which model and at which
 * effort (`providers/model/subagentPrefs.ts`, read when a session starts by
 * `claude.ts`, `codex.ts`, `antigravity.ts` and `antigravityCli.ts`).
 * Antigravity's subagents can be turned off but run on the session's model
 * and effort: agy has no separate setting for them.
 */
export function SubagentSettings() {
  useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  // The tabs every model setting has (the owner, 2026-11-20: `CliTabs.tsx`), each CLI keeping its own choice.
  const tabs = useInstalledClis();
  const [tab, showTab] = useShownCli("subagents", tabs);
  const provider = SUBAGENT_PROVIDERS.find((id) => id === tab);
  useEffect(() => {
    if (provider && isHarnessAvailable(provider)) void refreshHarnessCatalogs([provider]);
  }, [provider]);
  return (
    <Group title="Subagents">
      <CliTabsRow
        id="subagents-cli"
        label="Agent"
        description="Each agent keeps its own subagent setup: whether it may hand parts of a task to subagents, on which model and at which effort."
        clis={tabs}
        shown={tab}
        onShow={showTab}
      />
      {provider && tabAvailable(provider) ? (
        <ProviderSubagents key={provider} provider={provider} />
      ) : tab && tab !== MANTHAN_TAB && tab !== LOCAL_TAB && !tabAvailable(tab) ? (
        <Row id="subagents" label={`${tabTitle(tab)} subagents`} description={notAvailable(tab)}>
          <Select label={`Model for ${tabTitle(tab)} subagents`} value="default" options={NOT_AVAILABLE_OPTIONS} onChange={() => undefined} />
        </Row>
      ) : tab ? (
        <Row
          id="subagents"
          label={`${tabTitle(tab)} subagents`}
          description={
            tab === MANTHAN_TAB
              ? MANTHAN_PENDING
              : `${tabTitle(tab)} has no subagent setting of its own: its subagents, where it has any, run on the session's own model.`
          }
        >
          {null}
        </Row>
      ) : null}
    </Group>
  );
}
