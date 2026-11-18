// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
import {
  getHarnessAvailabilitySnapshot,
  isHarnessAvailable,
  subscribeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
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
    <Row id={`btw-${provider}`} label={`${title} side questions`} description={description}>
      <Select
        label={`Effort for ${title} side questions`}
        value={saved.effort || DEFAULT}
        onChange={(value) => saveBtwPref(provider, { ...saved, effort: value === DEFAULT ? "" : value })}
        options={subagentEffortOptions(models, model, model, saved.effort).map((option) =>
          option.value === DEFAULT ? { ...option, label: `Default (${fallback.effort || "model default"})` } : option,
        )}
      />
      <Select
        label={`Model for ${title} side questions`}
        value={saved.model || DEFAULT}
        onChange={(value) => saveBtwPref(provider, { ...saved, model: value === DEFAULT ? "" : value })}
        onOpen={() => {
          if (isHarnessAvailable(provider)) void refreshHarnessCatalogs([provider], { force: true });
        }}
        options={[
          { value: DEFAULT, label: `Default (${fallback.model || "the turn's model"})` },
          ...models.map((m) => ({ value: cliModelId(m), label: m.name })),
          // A saved model the catalog no longer lists still shows as chosen.
          ...(saved.model && !models.some((m) => cliModelId(m) === saved.model) ? [{ value: saved.model, label: saved.model }] : []),
        ]}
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
  useSyncExternalStore(subscribeHarnessAvailability, getHarnessAvailabilitySnapshot, getHarnessAvailabilitySnapshot);
  return (
    <Group title="Side questions (/btw)">
      {BTW_PROVIDERS.map((provider) => (
        <ProviderBtw key={provider} provider={provider} />
      ))}
    </Group>
  );
}
