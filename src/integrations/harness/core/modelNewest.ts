// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { AgentModel } from "../../../features/sessions/model/models";
import type { HarnessId } from "../../../features/sessions/model/session";
import {
  cheapestAntigravityLaunchId,
  newestAntigravityModel,
} from "../providers/antigravity/antigravityNewest";
import { newestClaudeModel } from "../providers/claude/claudeNewest";
import { newestCodexModel } from "../providers/codex/codexNewest";
import { newestCopilotModel } from "../providers/copilot/copilotNewest";

/*
 * "The newest model of a family" as the settings say it (the owner, 2026-11-10: every default and
 * every fallback is the newest of its family, so a new release is picked up without an edit).
 * memory-engine.json writes it as a plain STRING, because the engine reads the same entries as
 * `{ model: String, effort: String }` and refuses a whole settings file that holds an object there:
 *   - `"newest:<family>"` (Codex `"newest:luna"`, agy `"newest:flash"`, Claude `"newest:sonnet"`):
 *     resolved here, at the time it is used, against the provider's live model list (or its seed
 *     list before that), by the provider's own version ordering (`providers/<name>/<name>Newest.ts`);
 *   - a plain family alias (Claude's `"sonnet"`, `"haiku"`, `"opus"`): the Claude CLI resolves it to
 *     its newest itself, so it is passed on as it is;
 *   - any other plain string: a model pinned by the owner, kept as it is.
 * Used by `features/sessions/model/models.ts`, `features/providers/model/subagentPrefs.ts`,
 * `features/sessions/model/btwPrefs.ts`, `features/chat/model/research.ts`, `core/textHarness.ts`
 * and `providers/codex/codexText.ts`.
 */

/** What starts a "newest of this family" entry. */
export const NEWEST_PREFIX = "newest:";
export const TOP_PREFIX = "top:";

/** `"luna"` for `"newest:luna"` or `"top:luna"`; null for any other entry. */
export function newestFamilyOf(spec: string): string | null {
  const trimmed = spec.trim();
  const lower = trimmed.toLowerCase();
  const prefix = lower.startsWith(NEWEST_PREFIX)
    ? NEWEST_PREFIX
    : lower.startsWith(TOP_PREFIX)
      ? TOP_PREFIX
      : null;
  if (!prefix) return null;
  const family = trimmed.slice(prefix.length).trim().toLowerCase();
  return family === "" ? null : family;
}

type NewestOfFamily = (family: string, models: readonly AgentModel[]) => AgentModel | null;

/** Each provider's own reading of its model ids; a provider not listed has no newest-of-family. */
const NEWEST: Partial<Record<HarnessId, NewestOfFamily>> = {
  claude: newestClaudeModel,
  codex: newestCodexModel,
  antigravity: newestAntigravityModel,
  // Copilot's own named models (a family of several words); none on a free account, which runs Copilot's Auto.
  copilot: newestCopilotModel,
};

/** The newest model of `family` in `models`, by `harness`'s own version ordering; null when it lists none. */
export function newestModelOf(harness: HarnessId, family: string, models: readonly AgentModel[]): AgentModel | null {
  return NEWEST[harness]?.(family.trim().toLowerCase(), models) ?? null;
}

/**
 * The catalogue model an entry names, in `models`: for `"newest:<family>"` the newest of that
 * family; for a plain entry the model with that id or native id, else (a family alias such as
 * Claude's `"haiku"`) the newest of the family of that name. Null where `models` holds none.
 * Called by `workerModel` (research), `settingsDefaultModelId` and `resolveSpecNative`.
 */
export function resolveSpecModel(harness: HarnessId, spec: string, models: readonly AgentModel[]): AgentModel | null {
  const family = newestFamilyOf(spec);
  if (family) return newestModelOf(harness, family, models);
  const plain = spec.trim();
  if (plain === "") return null;
  const exact = models.find((model) => model.id === plain || model.nativeId === plain);
  return exact ?? newestModelOf(harness, plain, models);
}

/**
 * The model id to hand a provider's CLI for an entry: a `"newest:<family>"` becomes the native
 * id of the newest of that family in `models` ("" when it lists none, so the CLI runs its own
 * default); any other entry is passed on as it is, so a family alias stays an alias for the CLI
 * to resolve. Called by `defaultSubagentChoice`, `readOnlyDefault`, `defaultBtwChoice`,
 * `titleFallbackTarget` and `codexText.ts`.
 */
export function resolveSpecNative(harness: HarnessId, spec: string, models: readonly AgentModel[]): string {
  if (newestFamilyOf(spec) === null) return spec.trim();
  return resolveSpecModel(harness, spec, models)?.nativeId ?? "";
}

/**
 * The launch id of the cheapest variant of `model` (the lowest reasoning effort, for a provider
 * that names effort in the model id); the model's own native id for a provider that does not.
 * Called by `titleFallbackTarget`, for the title written on the cheapest.
 */
export function cheapestLaunchId(harness: HarnessId, model: AgentModel): string {
  return harness === "antigravity" ? cheapestAntigravityLaunchId(model) : (model.nativeId ?? "");
}
