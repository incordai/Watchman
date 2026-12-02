// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState, useSyncExternalStore } from "react";
import { apiSourcesSnapshot, isApiSource, refreshApiSources, subscribeApiSources } from "../model/apiSources";
import { loadSubModels, saveSubModel } from "../../providers/model/apiFallback";
import { isHarnessAvailable } from "../../../integrations/harness/core/availability";
import {
  CliTabsRow,
  LOCAL_TAB,
  MANTHAN_PENDING,
  MANTHAN_TAB,
  MODEL_CLIS,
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
import { modelForSpec } from "../../providers/model/apiServiceTiers";
import { resolvedEffortLabel, resolvedModelName } from "../model/resolvedDefaults";
import {
  saveSubagentPref,
  SUBAGENT_PROVIDERS,
  subagentModelChoice,
  useSubagentPref,
  type SubagentProvider,
} from "../../providers/model/subagentPrefs";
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
  useSyncExternalStore(
    subscribeSlotProviderAccounts,
    slotProviderAccountsRevision,
    slotProviderAccountsRevision,
  );
  const pref = useSubagentPref(provider);
  const models = modelsFor(provider);
  const title = HARNESS_TITLE[provider];
  const choose = subagentModelChoice(provider);
  const slot = `subagent:${provider}`;
  return (
    <Row
      // One tab shows at a time (`SubagentSettings`), so the row has one id the settings search finds.
      id="subagents"
      label={title}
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
            { value: DEFAULT, label: resolvedModelName(models, "", "Auto") },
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
      {pref.enabled && supportsProviderAccounts(provider) ? (
        <Select
          label={`Account for ${title} subagents`}
          value={slotProviderAccountId(slot, provider)}
          onChange={(accountId) => setSlotProviderAccountId(slot, provider, accountId)}
          options={providerAccounts(provider).map((acct) => ({
            value: acct.id,
            label: acct.label,
          }))}
        />
      ) : null}
    </Row>
  );
}

type ApiSourceModel = ReturnType<typeof apiSourcesSnapshot>[number]["models"][number];

function IncodeSubagentRow({
  route,
  sub,
  title,
  models,
  onSave,
}: {
  route: string;
  sub: string;
  title: string;
  models: readonly ApiSourceModel[];
  onSave: (route: string, value: string) => void;
}) {
  // Resolve `newest:<family>` specs against the live model list so raw `newest:` prefixes are never shown.
  const catalog = models.map((m) => ({ id: m.value, nativeId: m.value, harness: "incode" as const, name: m.label }));
  const isNewestSpec = sub.trim().toLowerCase().startsWith("newest:");
  const resolvedSpec = isNewestSpec ? (modelForSpec(sub, catalog)?.id ?? "") : "";
  const value = isNewestSpec ? (resolvedSpec || DEFAULT) : sub ? `${route}::${sub}` : DEFAULT;
  const showUnlisted = !isNewestSpec && Boolean(sub) && !models.some((m) => m.value === value);
  return (
    <Row
      id={`subagents-${route}`}
      label={title}
      description={`The model Incode's subagents use on ${title}. Their effort is the session's. Applies to sessions started after a change.`}
    >
      <Select
        label={`Model for ${title} subagents`}
        value={value}
        onOpen={() => void refreshApiSources()}
        options={[
          { value: DEFAULT, label: `${title}'s main model` },
          ...models.map((m) => ({ value: m.value, label: m.label, ...(m.group ? { group: m.group } : {}) })),
          ...(showUnlisted ? [{ value, label: sub }] : []),
        ]}
        onChange={(next) => onSave(route, next)}
      />
    </Row>
  );
}

/**
 * INCODE'S SUBAGENTS ON EVERY API SERVICE (the owner, 2026-11-27: sub-agents have every API model too). Incode runs a
 * sub-agent of an API service on that service's `sub_model` (Incode's settings file, set through
 * `providers/model/apiFallback.ts`); none: the service's main model. One row per service with a saved key, its models
 * from the engine's list (`apiSources.ts`, values `<route>::<model>`). On a CLI agent, Incode's sub-agents are that CLI's.
 */
function IncodeSubagents({ onlySourceKey }: { onlySourceKey?: string }) {
  const sources = useSyncExternalStore(subscribeApiSources, apiSourcesSnapshot, apiSourcesSnapshot);
  const [subs, setSubs] = useState<Record<string, string> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    loadSubModels().then(
      (read) => alive && setSubs(read),
      (error: unknown) => alive && setProblem(error instanceof Error ? error.message : String(error)),
    );
    return () => {
      alive = false;
    };
  }, []);
  if (problem || !subs) {
    return (
      <Row id="subagents" label="Subagent model" description={problem ?? "Reading Incode's settings…"}>
        {null}
      </Row>
    );
  }
  const rows = Object.entries(subs).flatMap(([route, sub]) => {
    const prefix = `${route}::`;
    const source = sources.find((s) => (!onlySourceKey || s.key === onlySourceKey) && s.models.some((m) => m.value.startsWith(prefix)));
    const models = source ? source.models.filter((m) => m.value.startsWith(prefix)) : [];
    return source && models.length > 0 ? [{ route, sub, title: source.title, models }] : [];
  });
  if (rows.length === 0) {
    return (
      <Row
        id="subagents"
        label="Incode subagents"
        description="On an agent CLI, Incode's subagents are that CLI's own. Save an API service's key in Settings › Providers to choose its subagents' model here."
      >
        {null}
      </Row>
    );
  }
  const save = (route: string, value: string) => {
    const model = value === DEFAULT ? "" : value.slice(route.length + 2);
    saveSubModel(route, model).then(
      () => setSubs((held) => ({ ...(held ?? {}), [route]: model })),
      (error: unknown) => setProblem(error instanceof Error ? error.message : String(error)),
    );
  };
  return (
    <>
      {rows.map((item) => (
        <IncodeSubagentRow key={item.route} {...item} onSave={save} />
      ))}
    </>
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
  // The tabs every model setting has (the owner, 2026-11-20: `CliTabs.tsx`), including configured API services.
  const tabs = useInstalledClis(MODEL_CLIS, true);
  const [tab, showTab] = useShownCli("subagents", tabs);
  const provider = SUBAGENT_PROVIDERS.find((id) => id === tab);
  useEffect(() => {
    if (provider && isHarnessAvailable(provider)) void refreshHarnessCatalogs([provider]);
  }, [provider]);
  return (
    <Group title="Subagents">
      <CliTabsRow
        id="subagents-cli"
        label="Subagent model"
        description="Each agent or API service keeps its own subagent model and effort."
        clis={tabs}
        shown={tab}
        onShow={showTab}
      />
      {provider && tabAvailable(provider) ? (
        <ProviderSubagents key={provider} provider={provider} />
      ) : tab && isApiSource(tab) ? (
        <IncodeSubagents key={tab} onlySourceKey={tab} />
      ) : tab === "incode" && tabAvailable(tab) ? (
        <IncodeSubagents />
      ) : tab && tab !== MANTHAN_TAB && tab !== LOCAL_TAB && !tabAvailable(tab) ? (
        <Row id="subagents" label={tabTitle(tab)} description={notAvailable(tab)}>
          <Select label={`Model for ${tabTitle(tab)} subagents`} value="default" options={NOT_AVAILABLE_OPTIONS} onChange={() => undefined} />
        </Row>
      ) : tab ? (
        <Row
          id="subagents"
          label={tabTitle(tab)}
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
