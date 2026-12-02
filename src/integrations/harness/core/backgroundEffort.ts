// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { textDefault } from "../../../features/providers/model/subagentPrefs";
import { modelEffortSetting, modelsFor, type AgentModel } from "../../../features/sessions/model/models";
import type { HarnessId } from "../../../features/sessions/model/session";
import { savedBackgroundEffort } from "../../../features/settings/model/backgroundModel";
import { resolveSpecModel } from "./modelNewest";

/*
 * THE EFFORT A BACKGROUND JOB RUNS AT (the owner, 2026-11-20: every model setting has a model AND an effort, as the
 * orchestrator's, and every background job defaults to the LOWEST effort its CLI takes, never high; Local: low is no
 * thinking). The choice is Settings › Agents › Job models, kept per CLI (`backgroundModel.ts` savedBackgroundEffort);
 * with none saved, or a saved one the model does not offer, the lowest the model offers. It reaches each CLI's text
 * runner as the model setting that CLI already reads: Claude `effort` (claudeText.ts textSettings), Codex
 * `reasoningEffort` (codexText.ts pickTextEffort), agy `effort`, folded into the model id (antigravityText.ts
 * agyModelArg), Copilot `effort` as `--reasoning-effort`, and only with a named model, never on Auto (copilotProtocol.ts
 * copilotArgs). Used by `textHarness.ts` (titles, branch names, commit and PR text, the reader) and by the Job models
 * page for the levels it offers (`settings/ui/JobModelRow.tsx` backgroundEffortOptions).
 */

/** Effort names from least to most thinking; the lowest a model offers is the one earliest here. */
const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultrathink"];

/** The levels Local takes: its own model has no list, only how much it thinks (`CliTabs.tsx` LOCAL_EFFORTS). */
export const LOCAL_EFFORT_LEVELS: readonly string[] = ["low", "medium", "high"];

/** The setting id each CLI reads its effort from, for a model its catalog does not list. */
const EFFORT_SETTING_BY_HARNESS: Partial<Record<HarnessId, string>> = {
  claude: "effort",
  codex: "reasoningEffort",
  antigravity: "effort",
  copilot: "effort",
  local: "effort",
};

/** The lowest of `levels` (a level this list does not know ranks after those it does), or null with none. */
export function lowestEffort(levels: readonly string[]): string | null {
  const rank = (level: string) => {
    const at = EFFORT_ORDER.indexOf(level);
    return at < 0 ? EFFORT_ORDER.length : at;
  };
  return levels.reduce<string | null>((lowest, level) => (lowest === null || rank(level) < rank(lowest) ? level : lowest), null);
}

/**
 * The catalog model a background job on `harness` runs: the one chosen (`chosen`, a catalog id), else the text tier's
 * model for the agent where the settings file names one (`textDefault`, `watchman.subagent_defaults.text`: Claude's and
 * Codex's own quick models), else undefined (the CLI's own default: agy's, Copilot's Auto).
 */
export function backgroundCatalogModel(harness: HarnessId, chosen?: string): AgentModel | undefined {
  const models = modelsFor(harness);
  if (chosen) {
    return (
      models.find((model) => model.id === chosen || model.nativeId === chosen) ??
      resolveSpecModel(harness, chosen, models) ??
      undefined
    );
  }
  const tier = textDefault(harness).model;
  const fromTier = tier ? (resolveSpecModel(harness, tier, models) ?? undefined) : undefined;
  if (fromTier) return fromTier;
  if (harness === "copilot" || harness === "incode") return undefined;
  return models.find((model) => Boolean(modelEffortSetting(model))) ?? models[0];
}

/**
 * The levels Incode runs at, read from its own effort setting (one list for all its agents, the API services' too; it
 * passes the level to each as `--effort` on a job's run, the owner, 2026-11-27). Its "the model's own" entry is not a
 * level. Empty before Incode's list is read. Used by the Incode tab and the API services' rows of the Job models page.
 */
export function incodeEffortLevels(): string[] {
  const listed = modelsFor("incode").find((model) => modelEffortSetting(model));
  const setting = listed ? modelEffortSetting(listed) : undefined;
  return (setting?.options.map((option) => option.value) ?? []).filter((level) => level !== "default");
}

/**
 * The effort levels a background job on `harness` can run at, as the CLI names them: Local's three; for a CLI, the
 * levels its model offers (none for Copilot's Auto, which takes no effort, and for a CLI with no model yet); Incode's own
 * levels when no Incode model is chosen ([`incodeEffortLevels`]).
 */
export function backgroundEffortLevels(harness: HarnessId, chosen?: string): string[] {
  if (harness === "local") return [...LOCAL_EFFORT_LEVELS];
  const model = backgroundCatalogModel(harness, chosen);
  const own = model ? (modelEffortSetting(model)?.options.map((option) => option.value) ?? []) : [];
  if (harness === "incode") return own.length > 0 ? own.filter((level) => level !== "default") : incodeEffortLevels();
  return own;
}

/**
 * The effort a background job on `harness` runs at: the one saved for it when its model offers that, else the LOWEST
 * the model offers; null when the model takes none (Copilot's Auto). `saved` stands in for the stored choice: a job kept elsewhere (the engine's,
 * Research's) passes its own, `null` for none; left out, the one saved for background text (`backgroundModel.ts`).
 */
export function backgroundEffortFor(
  harness: HarnessId,
  chosen?: string,
  saved: string | null | undefined = savedBackgroundEffort(harness),
): string | null {
  const levels = backgroundEffortLevels(harness, chosen);
  if (levels.length === 0) return null;
  return saved && levels.includes(saved) ? saved : lowestEffort(levels);
}

/**
 * The model settings a background text call on `harness` is made with: its effort under the setting id that CLI reads,
 * or undefined where it takes none. Called by `textHarness.ts` pickBackgroundText and chosenText.
 */
export function backgroundModelSettings(harness: HarnessId, chosen?: string): Record<string, string> | undefined {
  const effort = backgroundEffortFor(harness, chosen);
  if (!effort) return undefined;
  const model = backgroundCatalogModel(harness, chosen);
  const id = (model ? modelEffortSetting(model)?.id : undefined) ?? EFFORT_SETTING_BY_HARNESS[harness] ?? "effort";
  return { [id]: effort };
}
