// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Globe } from "../../../shared/ui/icons";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import {
  getHarnessAvailabilitySnapshot,
  harnessUnavailableHint,
  isHarnessAvailable,
  probeHarnessAvailability,
  subscribeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { ProviderKeysSettings } from "../../providers/ui/ProviderKeysSettings";
import { ApiFallbackSettings } from "../../providers/ui/ApiFallbackSettings";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import {
  getModelSnapshot,
  hasLiveCatalog,
  loadDefaultEfforts,
  modelEffortSetting,
  modelsFor,
  preferredModelSettings,
  resolveModel,
  saveDefaultEffort,
  subscribeModels,
} from "../../sessions/model/models";
import { pathKey, projectKey, projectName } from "../../../shared/lib/paths";
import { looksLikeProject, type RecentProject } from "../../projects/model/recents";
import { HARNESSES, HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import {
  loadProjectProviderSettings,
  projectProvidersRevision,
  subscribeProjectProviders,
} from "../../sessions/model/projectProviders";
import {
  loadTabGroupColors,
  loadTabGroupCustomColors,
  loadTabGroupMascots,
  resolveTabGroupColor,
  resolveTabGroupLogo,
  resolveTabGroupMascot,
} from "../../workspace/model/tabGroups";
import { useTabGroupLogos } from "../../projects/hooks/useTabGroupLogos";
import { ProjectLogoIcon } from "../../projects/ui/ProjectLogoIcon";
import { ProjectMascot } from "../../projects/ui/ProjectMascot";
import { loadClaudeHooks, saveClaudeHooks } from "../model/settings";
import { ClaudeDeliverySetting } from "./ClaudeDeliverySetting";
import { ProviderBinaryControl } from "./ProviderBinaryControl";
import {
  ProviderAccountsSettings,
  UsageDisplaySettings,
} from "./ProviderAccountsSettings";
import { Group, Row, Select, SettingsTabs, Toggle } from "./settingsControls";
import {
  effectiveDefaultHarness,
  providerRowState,
  useProviderDefaults,
  type ProviderDefaults,
} from "./useProviderDefaults";

/**
 * Settings › Providers: accounts and usage (`ProviderAccountsSettings.tsx`),
 * then each agent CLI with its default model, picker switch and CLI path
 * (globally or per project; `useProviderDefaults.ts` and
 * `ProviderBinaryControl.tsx`), the provider keys, how each agent reaches
 * Incord (`ClaudeDeliverySetting.tsx`, through the engine:
 * `memory/model/providerHooks.ts` and `memory/model/claudeMod.ts`), and the
 * Claude Code hooks switch. Shown by `SettingsView.tsx` for the `providers`
 * section.
 */

const GLOBAL_PROVIDER_SCOPE = "global";
/** The effort picker's "start at the effort last used" choice (nothing saved for the CLI). */
const LAST_USED = "last-used";

type ScopeOption = { value: string; label: string; icon?: ReactNode };

/** Global, then the current project and each recent one, once each. */
function providerScopeOptions(
  cwd: string | undefined,
  recents: RecentProject[] | undefined,
): ScopeOption[] {
  const options: ScopeOption[] = [
    {
      value: GLOBAL_PROVIDER_SCOPE,
      label: "Global",
      icon: (
        <Globe
          className="size-3.5 shrink-0 text-content/60"
          strokeWidth={1.75}
        />
      ),
    },
  ];
  const seen = new Set<string>();
  for (const path of [cwd, ...(recents ?? []).map((entry) => entry.path)]) {
    if (!path || !looksLikeProject(path)) continue;
    const key = pathKey(path);
    if (seen.has(key)) continue;
    seen.add(key);
    options.push({
      value: path,
      label: projectName(path),
      icon: <ProjectScopeIcon path={path} />,
    });
  }
  return options;
}

export function ProvidersPage({
  cwd,
  recents,
}: {
  cwd?: string;
  recents?: RecentProject[];
}) {
  useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  useSyncExternalStore(
    subscribeHarnessAvailability,
    getHarnessAvailabilitySnapshot,
    getHarnessAvailabilitySnapshot,
  );
  const providersRevision = useSyncExternalStore(
    subscribeProjectProviders,
    projectProvidersRevision,
    projectProvidersRevision,
  );
  void providersRevision;
  const [scope, setScope] = useState<string>(GLOBAL_PROVIDER_SCOPE);

  const scopeOptions = useMemo(
    () => providerScopeOptions(cwd, recents),
    [cwd, recents],
  );

  useEffect(() => {
    void probeHarnessAvailability();
  }, []);

  useEffect(() => {
    if (!scopeOptions.some((option) => option.value === scope)) {
      setScope(GLOBAL_PROVIDER_SCOPE);
    }
  }, [scope, scopeOptions]);

  return (
    <SettingsTabs
      label="Provider sections"
      tabs={[
        {
          id: "accounts",
          label: "Accounts",
          description: "Connected provider accounts, usage display, and email masking.",
          settingIds: [
            "provider-accounts",
            "antigravity-account",
            "show-remaining-usage",
            "mask-emails",
          ],
          content: (
            <>
              <ProviderAccountsSettings />
              <UsageDisplaySettings />
            </>
          ),
        },
        {
          id: "clis",
          label: "Agent CLIs",
          description:
            scope === GLOBAL_PROVIDER_SCOPE
              ? "Default model and picker visibility for each installed agent CLI."
              : `Default models and picker visibility for ${projectName(scope)}.`,
          settingIds: ["agent-clis"],
          content: (
            <AgentClisGroup
              project={scope === GLOBAL_PROVIDER_SCOPE ? null : scope}
              scope={scope}
              scopeOptions={scopeOptions}
              onScope={setScope}
            />
          ),
        },
        {
          id: "keys",
          label: "API keys",
          description: "API keys stored in the system credential store and fallback routing.",
          settingIds: ["provider-keys", "api-fallback"],
          content: (
            <>
              <ProviderKeysSettings />
              <div className="pt-6">
                <ApiFallbackSettings />
              </div>
            </>
          ),
        },
        {
          id: "hooks",
          label: "Hooks & delivery",
          description: "How each agent connects to Incord's memory, rules, and guard.",
          settingIds: ["claude-delivery", "claude-hooks"],
          content: (
            <>
              <ClaudeDeliverySetting />
              <ClaudeHooksSetting />
            </>
          ),
        },
      ]}
    />
  );
}

/** Agent CLIs: one row per provider, for the scope picked in its header. */
function AgentClisGroup({
  project,
  scope,
  scopeOptions,
  onScope,
}: {
  project: string | null;
  scope: string;
  scopeOptions: ScopeOption[];
  onScope: (scope: string) => void;
}) {
  const { choice, defaultModels, hiddenGlobally, onModelChange, onDefault, onPickerVisible } =
    useProviderDefaults(project);
  const defaults: ProviderDefaults = {
    project,
    projectSettings: project ? loadProjectProviderSettings(project) : {},
    choice,
    defaultModels,
    hiddenGlobally,
  };
  const defaultHarness = effectiveDefaultHarness(defaults);

  return (
    <Group
      id="agent-clis"
      title="Agent CLIs"
      action={
        <Select
          label="Provider defaults scope"
          value={scope}
          options={scopeOptions}
          onChange={onScope}
        />
      }
      description={
        project
          ? `These defaults apply to ${projectName(project)} only. A provider with Show in picker off is also kept out of new conversations started in this project. CLI paths remain global for Watchman.`
          : "A provider is listed as installed once its CLI is found on your PATH. Uninstalled CLIs stay listed but are left out of the model picker, as are installed ones with Show in picker off. The model beside a provider is what its new conversations start with; Use by default picks the provider itself. CLI paths are global for Watchman and apply to every project."
      }
    >
      {HARNESSES.map((harness) => (
        <ProviderRow
          key={harness}
          harness={harness}
          {...providerRowState(harness, defaults, defaultHarness)}
          onDefault={onDefault}
          onModelChange={onModelChange}
          onPickerVisible={(visible) => onPickerVisible(harness, visible)}
        />
      ))}
    </Group>
  );
}

function ClaudeHooksSetting() {
  const [claudeHooks, setClaudeHooks] = useState(loadClaudeHooks);

  const onClaudeHooks = (next: boolean) => {
    saveClaudeHooks(next);
    setClaudeHooks(next);
  };

  return (
    <Group title="Advanced">
      <Row
        id="claude-hooks"
        label="Claude Code hooks"
        description="Run the hooks configured in your settings.json files — PreToolUse command rewrites, blocks, notifications, and the rest — just as the Claude Code CLI would. Turn this off if a hook is misbehaving and you need the session back. Takes effect on the next turn."
      >
        <Toggle
          label="Claude Code hooks"
          on={claudeHooks}
          onChange={onClaudeHooks}
        />
      </Row>
    </Group>
  );
}

/** The icon the project rail shows: custom logo, else the project mascot. */
function ProjectScopeIcon({ path }: { path: string }) {
  const logos = useTabGroupLogos();
  const [colors] = useState(loadTabGroupColors);
  const [customColors] = useState(loadTabGroupCustomColors);
  const [mascots] = useState(loadTabGroupMascots);
  const key = projectKey(path);
  const name = projectName(path);
  const logoPath = resolveTabGroupLogo(key, logos);
  if (logoPath) {
    return (
      <ProjectLogoIcon
        path={logoPath}
        className="size-4 rounded-sm"
        imageClassName="size-4"
      />
    );
  }
  return (
    <ProjectMascot
      project={name}
      color={resolveTabGroupColor(key, colors, customColors, name)}
      name={resolveTabGroupMascot(key, mascots)}
      className="size-3.5"
    />
  );
}

function ProviderRow({
  harness,
  selectedModel,
  isDefault,
  inPicker,
  pickerLocked = false,
  onDefault,
  onModelChange,
  onPickerVisible,
}: {
  harness: HarnessId;
  selectedModel: string;
  isDefault: boolean;
  inPicker: boolean;
  /** Globally hidden providers cannot be turned on per project. */
  pickerLocked?: boolean;
  onDefault: (harness: HarnessId, model: string) => void;
  onModelChange: (harness: HarnessId, model: string) => void;
  onPickerVisible: (visible: boolean) => void;
}) {
  const models = modelsFor(harness);
  const available = isHarnessAvailable(harness);
  const current =
    models.length > 0 ? resolveModel(harness, selectedModel) : null;
  // The effort a new conversation starts at (the owner, 2026-11-27: every place an agent is chosen has its high/low).
  const [savedEffort, setSavedEffort] = useState(() => loadDefaultEfforts()[harness] ?? "");
  const effortSetting = current ? modelEffortSetting(current) : undefined;
  // With none saved a conversation starts at the effort last used, by name (`models.ts` preferredModelSettings).
  const lastEffort = current && effortSetting ? preferredModelSettings(current)[effortSetting.id] : undefined;
  const lastLabel = effortSetting?.options.find((option) => option.value === lastEffort)?.label ?? lastEffort;

  useEffect(() => {
    if (!available || hasLiveCatalog(harness)) return;
    void refreshHarnessCatalogs([harness]);
  }, [available, harness]);

  return (
    <Row
      label={
        <span className="flex items-center gap-2">
          <HarnessIcon harness={harness} className="size-4 shrink-0" />
          {HARNESS_TITLE[harness]}
          <ProviderBinaryControl provider={harness} />
          {isDefault ? (
            <span className="rounded-full bg-content/10 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-content/60">
              Default
            </span>
          ) : null}
        </span>
      }
      description={
        available
          ? `${models.length} ${models.length === 1 ? "model" : "models"} available.`
          : harnessUnavailableHint(harness)
      }
    >
      {current ? (
        <Select
          label={`${HARNESS_TITLE[harness]} model`}
          value={current.id}
          onChange={(next) => onModelChange(harness, next)}
          onOpen={() => {
            // Opening the dropdown is an explicit refresh: fallbacks keep
            // `models` non-empty, and routine refreshes skip once a live
            // catalog exists, so force this one past that skip.
            if (available) {
              void refreshHarnessCatalogs([harness], { force: true });
            }
          }}
          options={models.map((item) => ({
            value: item.id,
            label: item.name,
          }))}
        />
      ) : null}
      {current && effortSetting ? (
        <Select
          label={`${HARNESS_TITLE[harness]} effort`}
          value={savedEffort && effortSetting.options.some((option) => option.value === savedEffort) ? savedEffort : LAST_USED}
          onChange={(next) => {
            const level = next === LAST_USED ? "" : next;
            saveDefaultEffort(harness, level || null);
            setSavedEffort(level);
          }}
          options={[
            // The level a new conversation starts at with none saved (the last used), by its name alone (the owner, 2026-11-27).
            { value: LAST_USED, label: lastLabel || effortSetting.options[0]?.label || "" },
            ...effortSetting.options.map((option) => ({ value: option.value, label: option.label })),
          ]}
        />
      ) : null}
      <SecondaryButton
        onClick={() => current && onDefault(harness, current.id)}
        disabled={isDefault || !current}
      >
        {isDefault ? "Default" : "Use by default"}
      </SecondaryButton>
      {available ? (
        <div className="flex items-center gap-2">
          <span className="text-[12px] text-content/50">
            {pickerLocked ? "Hidden globally" : "Show in picker"}
          </span>
          <Toggle
            label={`Show ${HARNESS_TITLE[harness]} in the model picker`}
            on={inPicker}
            onChange={onPickerVisible}
            disabled={pickerLocked}
          />
        </div>
      ) : null}
    </Row>
  );
}
