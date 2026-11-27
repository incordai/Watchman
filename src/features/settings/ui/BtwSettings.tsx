// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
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
import { getModelSnapshot, modelsFor, subscribeModels } from "../../sessions/model/models";
import { HARNESS_TITLE } from "../../sessions/model/session";
import {
  BTW_PROVIDERS,
  defaultBtwChoice,
  saveBtwPref,
  useSavedBtwPref,
  type BtwProvider,
} from "../../sessions/model/btwPrefs";
import { Group, Row, Select } from "./settingsControls";
import { resolvedModelName } from "../model/resolvedDefaults";
import { subagentEffortOptions } from "./SubagentSettings";

const DEFAULT = "default";

/** The id a CLI takes for `model`: its own (native) id when the catalog has one. */
function cliModelId(model: { id: string; nativeId?: string }): string {
  return model.nativeId ?? model.id;
}

function ProviderBtw({ provider }: { provider: BtwProvider }) {
  const saved = useSavedBtwPref(provider);
  const fallback = defaultBtwChoice(provider);
  const models = modelsFor(provider);
  const title = HARNESS_TITLE[provider];
  const model = saved.model || fallback.model;
  const effort = saved.effort || fallback.effort;
  const description = isHarnessAvailable(provider)
    ? `A /btw question beside a ${title} turn starts on ${model || "the turn's own model"}${effort ? ` at ${effort} effort` : ""}. It only reads and looks things up; the model picked in the /btw sheet still wins for that question.`
    : `${title} is not installed; this applies once it is.`;
  return (
    // One tab shows at a time (`BtwSettings`), so the row has one id the settings search finds.
    // Model, then effort: the order every model setting has (the owner, 2026-11-27: one kind of setting everywhere).
    <Row id="btw" label={`${title} side questions`} description={description}>
      <Select
        label={`Model for ${title} side questions`}
        value={saved.model || DEFAULT}
        onChange={(value) => saveBtwPref(provider, { ...saved, model: value === DEFAULT ? "" : value })}
        onOpen={() => {
          if (isHarnessAvailable(provider)) void refreshHarnessCatalogs([provider], { force: true });
        }}
        options={[
          // With no model in the settings file (Incode) a side question asks on the turn's own model: said so, not a guess.
          { value: DEFAULT, label: fallback.model ? resolvedModelName(models, fallback.model, "the session's own model") : "The turn's own model" },
          ...models.map((m) => ({ value: cliModelId(m), label: m.name })),
          // A saved model the catalog no longer lists still shows as chosen.
          ...(saved.model && !models.some((m) => cliModelId(m) === saved.model) ? [{ value: saved.model, label: saved.model }] : []),
        ]}
      />
      <Select
        label={`Effort for ${title} side questions`}
        value={saved.effort || DEFAULT}
        onChange={(value) => saveBtwPref(provider, { ...saved, effort: value === DEFAULT ? "" : value })}
        // What the effort is when none is picked, by name (`resolvedDefaults.ts`), never the word "default"; the settings
        // file's word as a level ("Low").
        options={subagentEffortOptions(models, model, model, saved.effort).map((option) =>
          option.value === DEFAULT
            ? { ...option, label: fallback.effort ? fallback.effort[0]!.toUpperCase() + fallback.effort.slice(1) : option.label }
            : option,
        )}
      />
    </Row>
  );
}

/**
 * Settings › Providers › Side questions (the owner, 2026-11-07): the model and
 * effort a `/btw` question starts on, for Claude, Codex and Antigravity
 * (`sessions/model/btwPrefs.ts` BTW_PROVIDERS; the default is `watchman.btw_defaults` in
 * `memory-engine.json`). Read by `BtwSheet.tsx` and `useBtwThreads.ts`.
 */
export function BtwSettings() {
  useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  // The tabs every model setting has (the owner, 2026-11-20: `CliTabs.tsx`), each CLI keeping its own choice.
  const tabs = useInstalledClis();
  const [tab, showTab] = useShownCli("btw", tabs);
  const provider = BTW_PROVIDERS.find((id) => id === tab);
  return (
    <Group title="Side questions (/btw)">
      <CliTabsRow
        id="btw-cli"
        label="Agent"
        description="Each agent keeps its own model and effort for a /btw question asked beside its turn."
        clis={tabs}
        shown={tab}
        onShow={showTab}
      />
      {provider && tabAvailable(provider) ? (
        <ProviderBtw key={provider} provider={provider} />
      ) : tab && tab !== MANTHAN_TAB && tab !== LOCAL_TAB && !tabAvailable(tab) ? (
        <Row id="btw" label={`${tabTitle(tab)} side questions`} description={notAvailable(tab)}>
          <Select label={`Model for ${tabTitle(tab)} side questions`} value="default" options={NOT_AVAILABLE_OPTIONS} onChange={() => undefined} />
        </Row>
      ) : tab ? (
        <Row
          id="btw"
          label={`${tabTitle(tab)} side questions`}
          description={
            tab === MANTHAN_TAB
              ? MANTHAN_PENDING
              : `A /btw question beside a ${tabTitle(tab)} turn runs on the turn's own model: there is no separate setting for it yet.`
          }
        >
          {null}
        </Row>
      ) : null}
    </Group>
  );
}
