import { useEffect, useSyncExternalStore } from "react";
import {
  getHarnessAvailabilitySnapshot,
  isHarnessAvailable,
  subscribeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { getModelSnapshot, modelsFor, subscribeModels } from "../../sessions/model/models";
import { HARNESS_TITLE } from "../../sessions/model/session";
import {
  saveSubagentPref,
  SUBAGENT_PROVIDERS,
  useSubagentPref,
  type SubagentProvider,
} from "../../providers/model/subagentPrefs";
import { Group, Row, Select, Toggle } from "./settingsControls";

const DEFAULT = "default";

/** The id a CLI takes for `model`: its own (native) id when the catalog has one. */
function cliModelId(model: { id: string; nativeId?: string }): string {
  return model.nativeId ?? model.id;
}

function ProviderSubagents({ provider }: { provider: SubagentProvider }) {
  const pref = useSubagentPref(provider);
  const models = modelsFor(provider);
  const title = HARNESS_TITLE[provider];
  return (
    <Row
      id={`subagents-${provider}`}
      label={`${title} subagents`}
      description={
        !isHarnessAvailable(provider)
          ? `${title} is not installed; this applies once it is.`
          : pref.enabled
            ? `${title} may hand parts of a task to subagents, on ${pref.model ? "the model chosen here" : "its own default model"}. Applies to sessions started after a change.`
            : `${title} does every task itself, with no subagents. Applies to sessions started after a change.`
      }
    >
      <Toggle
        label={`${title} subagents`}
        on={pref.enabled}
        onChange={(enabled) => saveSubagentPref(provider, { ...pref, enabled })}
      />
      {pref.enabled ? (
        <Select
          label={`Model for ${title} subagents`}
          value={pref.model || DEFAULT}
          onChange={(value) => saveSubagentPref(provider, { ...pref, model: value === DEFAULT ? "" : value })}
          onOpen={() => {
            if (isHarnessAvailable(provider)) void refreshHarnessCatalogs([provider], { force: true });
          }}
          options={[
            { value: DEFAULT, label: "Provider default" },
            ...models.map((model) => ({ value: cliModelId(model), label: model.name })),
            // A saved model the catalog no longer lists still shows as chosen.
            ...(pref.model && !models.some((model) => cliModelId(model) === pref.model)
              ? [{ value: pref.model, label: pref.model }]
              : []),
          ]}
        />
      ) : null}
    </Row>
  );
}

/**
 * Settings › Providers › Subagents (the owner, 2026-11-03): for each agent
 * that has subagents, whether it may use them and on which model
 * (`providers/model/subagentPrefs.ts`, read when a session starts by
 * `claude.ts` and `codex.ts`). Antigravity has no such control in its CLI, so
 * it is named as having none. Only installed agents are listed.
 */
export function SubagentSettings() {
  useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  useSyncExternalStore(subscribeHarnessAvailability, getHarnessAvailabilitySnapshot, getHarnessAvailabilitySnapshot);
  const installed = SUBAGENT_PROVIDERS.filter((provider) => isHarnessAvailable(provider));
  // Keyed by the list's text: it changes only when an agent is installed or removed.
  const installedKey = installed.join(",");
  useEffect(() => {
    const list = SUBAGENT_PROVIDERS.filter((provider) => installedKey.split(",").includes(provider));
    if (list.length) void refreshHarnessCatalogs(list);
  }, [installedKey]);
  return (
    <Group title="Subagents">
      {SUBAGENT_PROVIDERS.map((provider) => (
        <ProviderSubagents key={provider} provider={provider} />
      ))}
      {isHarnessAvailable("antigravity") ? (
        <Row
          id="subagents-antigravity"
          label={HARNESS_TITLE.antigravity}
          description="Antigravity's CLI has no subagent setting, so there is nothing to turn on or off here."
        >
          {null}
        </Row>
      ) : null}
    </Group>
  );
}
