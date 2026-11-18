// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState } from "react";
import {
  defaultModelId,
  firstEnabledHarness,
  loadDefaultModels,
  loadHiddenPickerProviders,
  loadLastModelChoice,
  saveDefaultModel,
  saveLastModelChoice,
  savePickerProviderVisible,
  type LastModelChoice,
} from "../../sessions/model/models";
import type { HarnessId } from "../../sessions/model/session";
import {
  setProjectDefaultModel,
  setProjectDefaultProvider,
  setProjectProviderHidden,
  type ProjectProviderSettings,
} from "../../sessions/model/projectProviders";

/**
 * Settings › Providers › Agent CLIs: each provider's default model, the
 * default provider, and picker visibility, globally or for one project.
 * Used by `AgentClisGroup` in `ProvidersPage.tsx`.
 */
export function useProviderDefaults(project: string | null) {
  const [choice, setChoice] = useState(loadLastModelChoice);
  const [defaultModels, setDefaultModels] = useState(loadDefaultModels);
  const [hiddenGlobally, setHiddenGlobally] = useState(
    loadHiddenPickerProviders,
  );

  const onModelChange = (harness: HarnessId, model: string) => {
    if (project) {
      setProjectDefaultModel(project, harness, model);
      return;
    }
    saveDefaultModel(harness, model);
    setDefaultModels((prev) => ({ ...prev, [harness]: model }));
    if (choice?.harness === harness) {
      saveLastModelChoice(harness, model);
      setChoice({ harness, model });
    }
  };

  const onDefault = (harness: HarnessId, model: string) => {
    if (project) {
      setProjectDefaultProvider(project, harness, model);
      return;
    }
    saveLastModelChoice(harness, model);
    setDefaultModels((prev) => ({ ...prev, [harness]: model }));
    setChoice({ harness, model });
  };

  const onPickerVisible = (harness: HarnessId, visible: boolean) => {
    if (project) {
      setProjectProviderHidden(project, harness, !visible);
      return;
    }
    savePickerProviderVisible(harness, visible);
    setHiddenGlobally((prev) =>
      visible
        ? prev.filter((id) => id !== harness)
        : [...new Set([...prev, harness])],
    );
  };

  return {
    choice,
    defaultModels,
    hiddenGlobally,
    onModelChange,
    onDefault,
    onPickerVisible,
  };
}

/** What every provider row reads to show its model, Default badge and picker switch. */
export type ProviderDefaults = {
  /** The project in scope, or null for the global defaults. */
  project: string | null;
  projectSettings: ProjectProviderSettings;
  choice: LastModelChoice | null;
  defaultModels: Partial<Record<HarnessId, string>>;
  hiddenGlobally: HarnessId[];
};

/**
 * The provider new conversations start with. A project without overrides
 * inherits the global default provider, the same way `defaultSessionChoice`
 * resolves it for new conversations.
 */
export function effectiveDefaultHarness({
  project,
  projectSettings,
  choice,
}: ProviderDefaults): HarnessId | null {
  return project
    ? firstEnabledHarness(
        project,
        projectSettings.defaultHarness ?? choice?.harness ?? "cursor",
      )
    : (choice?.harness ?? null);
}

/** One provider row's model, default flag and picker switch, globally or for the project in scope. */
export function providerRowState(
  harness: HarnessId,
  defaults: ProviderDefaults,
  defaultHarness: HarnessId | null,
) {
  const { project, projectSettings, choice, defaultModels, hiddenGlobally } =
    defaults;
  const hiddenHere = hiddenGlobally.includes(harness);
  const inPicker = project
    ? !(projectSettings.hidden ?? []).includes(harness) && !hiddenHere
    : !hiddenHere;
  // A globally hidden provider stays out of every project's picker, so
  // the project toggle is shown locked rather than appearing to work.
  const pickerLocked = project != null && hiddenHere;
  const globalModel =
    defaultModels[harness] ??
    (choice?.harness === harness ? choice.model : defaultModelId(harness));
  const selectedModel = project
    ? (projectSettings.models?.[harness] ??
      (projectSettings.defaultHarness === harness
        ? projectSettings.defaultModel
        : undefined) ??
      globalModel)
    : globalModel;
  const isDefault = project
    ? defaultHarness === harness
    : choice?.harness === harness;
  return { inPicker, pickerLocked, selectedModel, isDefault };
}
