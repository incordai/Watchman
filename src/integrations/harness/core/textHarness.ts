// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { HarnessId } from "../../../features/sessions/model/session";
import { activeCli } from "../../../features/providers/model/activeCli";
import { apiLevelModel, incodeRunsOn } from "../../../features/providers/model/apiServiceTiers";
import { modelsFor, nativeModelId } from "../../../features/sessions/model/models";
import { cheapestLaunchId, newestFamilyOf, resolveSpecModel } from "./modelNewest";
import { backgroundModelSettings } from "./backgroundEffort";
import {
  backgroundModelFor,
  titleFallbackHarnesses,
  titleFallbackModel,
  titleModelDefault,
} from "../../../features/settings/model/backgroundModel";
import { appLog } from "../../../shared/appLog";
import { hasProbedHarnessAvailability, isHarnessAvailable } from "./availability";
import type { PrContent } from "../../../features/source-control/model/gitText";
import { withoutAgentAttribution } from "../../../features/source-control/model/agentAttribution";
import {
  generateHarnessCommitMessage,
  generateHarnessPrContent,
  warmupHarnessText,
} from "./registry";

/** The agents that can write Watchman's background text (titles, branch names, commit and PR text). */
export const TEXT_HARNESSES: HarnessId[] = [
  "incode",
  "claude",
  "cursor",
  "codex",
  "grok",
  "opencode",
  "antigravity",
  "copilot",
];

/** The message when no agent in TEXT_HARNESSES is installed. */
export const NO_TEXT_AGENT = "No agent that can write text is installed.";

/**
 * Pick the harness used for titles, commit messages, and PR text: `preferred`
 * first, then TEXT_HARNESSES in order, only an installed one. Before the first
 * install probe, `preferred` (the session's own agent, which is running); after
 * it, null when none is installed (it used to answer Cursor, installed or not;
 * parity row 5).
 */
export function pickTextHarness(preferred?: HarnessId): HarnessId | null {
  // THE ACTIVE CLI FIRST (the owner, 2026-11-22): the last CLI picked in any composer is the one every background job uses
  // (`activeCli.ts`), before the session's own agent; with none picked yet it is the session's, as before.
  const active = activeCli();
  const lead = active && TEXT_HARNESSES.includes(active) && isHarnessAvailable(active) ? active : preferred;
  const writes = lead !== undefined && TEXT_HARNESSES.includes(lead);
  const ordered = writes
    ? [lead, ...TEXT_HARNESSES.filter((id) => id !== lead)]
    : TEXT_HARNESSES;
  const installed = ordered.find((id) => isHarnessAvailable(id));
  if (installed) return installed;
  return writes && !hasProbedHarnessAvailability() ? lead : null;
}

/**
 * Where a background job runs: an agent, the provider's own model id (absent: that agent's quick model), and the model
 * settings that carry its effort (`backgroundEffort.ts`: the effort chosen in Settings › Agents, else the lowest the
 * model offers; absent where the CLI takes none, as Copilot's Auto).
 */
export type BackgroundText = { harness: HarnessId; model?: string; modelSettings?: Record<string, string> };

/**
 * The agent and model a background job runs on: the CLI the user works with (`preferred`, the session's agent, else
 * the first installed that writes text: `pickTextHarness`), on THAT CLI's model from Settings › Agents (the owner,
 * 2026-11-20: a tab per CLI, each keeping its own; `backgroundModel.ts` backgroundModelFor), else its own quick model.
 * Called by `warmupText`, `generateCommitMessage` and `generatePrContent` below, and by `useSubmitSession` for a new
 * worktree's branch name. The session title job alone has a default of its own, see `backgroundTitleTarget`. Null
 * when no agent that writes text is installed.
 */
/** `harness`'s background model from Settings › Agents while it is installed and writes text, else null. */
function chosenText(harness: HarnessId): BackgroundText | null {
  const model = backgroundModelFor(harness);
  if (!model || !TEXT_HARNESSES.includes(harness) || !isHarnessAvailable(harness)) return null;
  const modelSettings = backgroundModelSettings(harness, model);
  return { harness, model: nativeModelId(model) || undefined, ...(modelSettings ? { modelSettings } : {}) };
}

export function pickBackgroundText(preferred?: HarnessId): BackgroundText | null {
  const harness = pickTextHarness(preferred);
  if (!harness) return null;
  const model = backgroundModelFor(harness);
  // The effort too (the owner, 2026-11-20: every model setting has one; a job runs at the lowest unless chosen).
  const modelSettings = backgroundModelSettings(harness, model);
  const effort = modelSettings ? { modelSettings } : {};
  if (model) return { harness, model: nativeModelId(model) || undefined, ...effort };
  if (harness === "incode") {
    const on = incodeRunsOn();
    if (on && !on.cli) {
      const apiModel = apiLevelModel(on.route, "background", on.picked);
      if (apiModel) return { harness, model: apiModel, ...effort };
    }
  }
  return { harness, ...effort };
}

/** Starts the background model's agent ahead of a job; calls `warmupHarnessText`. */
export async function warmupText(cwd: string, preferred?: HarnessId): Promise<void> {
  const text = pickBackgroundText(preferred);
  if (text) await warmupHarnessText(text.harness, cwd);
}

/**
 * A commit message for the staged changes at `cwd`. Called by
 * `GitChangesPanel.tsx` and `SwitchBranchDialog.tsx`; runs
 * `generateHarnessCommitMessage` on `pickBackgroundText(preferred)`, without an
 * agent's credit line (`agentAttribution.ts`).
 */
export async function generateCommitMessage(
  cwd: string,
  preferred?: HarnessId,
  signal?: AbortSignal,
): Promise<string> {
  const text = pickBackgroundText(preferred);
  if (!text) throw new Error(NO_TEXT_AGENT);
  return withoutAgentAttribution(await generateHarnessCommitMessage(text.harness, cwd, signal, text.model, text.modelSettings));
}

/**
 * A pull request's title and body for the branch at `cwd`. Called by
 * `GitChangesPanel.tsx`; runs `generateHarnessPrContent` on
 * `pickBackgroundText(preferred)`; the body without an agent's credit line.
 */
export async function generatePrContent(
  cwd: string,
  preferred?: HarnessId,
): Promise<(PrContent & { base: string; head: string }) | null> {
  const text = pickBackgroundText(preferred);
  if (!text) return null;
  const content = await generateHarnessPrContent(text.harness, cwd, text.model, text.modelSettings);
  return content ? { ...content, body: withoutAgentAttribution(content.body) } : null;
}

/**
 * Where a session's title is written: the agent, its model, and the provider
 * account to use. `byDefault` marks the title job's default model (the local Mini
 * LLM), which `runTitleJob` may leave for the session's own agent.
 */
export type TitleTarget = BackgroundText & { providerAccountId?: string; byDefault?: true };

/**
 * The title job's default model (memory-engine.json `watchman.title_model_default`,
 * the local Mini LLM) while its provider is ready: for Mini, while the engine has
 * the model downloaded and serves it (`availability.ts`). Null where the settings
 * name none or it is not ready. Called by `backgroundTitleTarget`.
 */
function titleDefaultTarget(): TitleTarget | null {
  const model = titleModelDefault();
  if (!model || !isHarnessAvailable(model.harness)) return null;
  const modelSettings = backgroundModelSettings(model.harness, undefined);
  return { harness: model.harness, model: nativeModelId(model.model) || undefined, byDefault: true, ...(modelSettings ? { modelSettings } : {}) };
}

/**
 * The session's own agent (`harness`) on its provider account, writing a title on its
 * cheapest model, the one `watchman.title_model_default.fallback` in memory-engine.json
 * names for that agent (the owner, 2026-11-10); on its own quick model where the file
 * names none. The entry is the newest of its family, never an old one (`core/modelNewest.ts`):
 * `newest:<family>` is worked out against the agent's live model list now, at its lowest
 * effort (agy's `-low` variant), and a family alias such as Claude's `haiku` goes to the CLI
 * as it is for the CLI to resolve; a pinned id is kept. Where a title lands when the default
 * cannot write it. Called by `backgroundTitleTarget` and by `useSubmitSession` (as
 * `runTitleJob`'s `own`); calls `titleFallbackModel`, `resolveSpecModel` and `cheapestLaunchId`.
 */
export function titleFallbackTarget(harness: HarnessId, providerAccountId?: string): TitleTarget {
  if (harness === "incode") {
    const on = incodeRunsOn();
    if (on && !on.cli) {
      const apiModel = apiLevelModel(on.route, "background", on.picked);
      return { harness, providerAccountId, ...(apiModel ? { model: apiModel } : {}) };
    }
  }
  const spec = titleFallbackModel(harness);
  let model = "";
  if (spec && newestFamilyOf(spec) === null) {
    model = spec;
  } else if (spec) {
    const found = resolveSpecModel(harness, spec, modelsFor(harness));
    if (found) model = cheapestLaunchId(harness, found);
  }
  return { harness, providerAccountId, ...(model ? { model } : {}) };
}

/**
 * Where a session's title is written, first that applies: the model the owner
 * chose in Settings › Providers › Background model (`backgroundModel.ts`), keeping
 * the account only when it is the same agent; else the title job's default, the
 * local Mini LLM, while it is ready (the owner, 2026-11-10: titles only); else the
 * session's own agent on its cheapest model (`titleFallbackTarget`) where the settings
 * name a default, as before (its quick model) where they name none. Called by
 * `useSubmitSession`, which hands the result to `generateHarnessTitle`
 * (registry.ts) through `runTitleJob`; calls `chosenText`, `titleDefaultTarget` and
 * `titleFallbackTarget`.
 */
export function backgroundTitleTarget(
  harness: HarnessId,
  providerAccountId?: string,
): TitleTarget {
  // The session's own CLI on its background model from Settings (a tab per CLI, the owner, 2026-11-20).
  const chosen = chosenText(harness);
  if (chosen?.model) return { ...chosen, providerAccountId };
  if (!titleModelDefault()) return { harness, providerAccountId };
  return titleDefaultTarget() ?? titleFallbackTarget(harness, providerAccountId);
}

/**
 * Says in the log that a title did not use the default model because it is not
 * ready (not downloaded, or the engine cannot serve it): the title is written by
 * `target`, the session's own agent. Nothing when the owner chose a model or the
 * settings name no default. Called by `runTitleJob`.
 */
function noteTitleDefaultNotReady(target: TitleTarget): void {
  const model = titleModelDefault();
  if (!model || chosenText(target.harness)?.model || isHarnessAvailable(model.harness)) return;
  appLog(
    "background.default",
    `session title: ${model.label} is not ready (the engine has no local model to run), so this title uses ${target.harness} on ${target.model ?? "its quick model"}`,
  );
}

/**
 * The other installed agents a title goes to when the agent `except` cannot write it, in the
 * order `watchman.title_model_default.fallback` names them (`titleFallbackHarnesses`), each on
 * its cheapest model on its default account (`titleFallbackTarget`). Called by `runTitleJob`.
 */
export function titleBackupTargets(except: HarnessId): TitleTarget[] {
  if (except === "incode") {
    const on = incodeRunsOn();
    if (on && !on.cli) return [];
  }
  return titleFallbackHarnesses()
    .filter((id) => id !== except && isHarnessAvailable(id))
    .map((id) => titleFallbackTarget(id));
}

/** The words for a target in the log: its agent and model. */
function targetName(target: TitleTarget): string {
  return `${target.harness} on ${target.model ?? "its quick model"}`;
}

/**
 * Writes one session title on `target`; where that is the title job's default
 * model and it fails or has no usable answer (`null`), writes it again on `own`,
 * the session's own agent on its cheapest model (`titleFallbackTarget`), and where
 * that fails too (out of credit, not signed in), on each other installed agent in
 * turn (`titleBackupTargets`; the owner, 2026-11-11: "if codex is out of money it
 * will fall back to haiku"), saying each step in the log: a title never fails while
 * an agent can write it. THE FALLBACK COVERS THIS TITLE ONLY: nothing remembers the
 * failure, so the next title tries the default first again (the owner, 2026-11-10:
 * it costs nothing), and the default is skipped only where the engine says it is
 * not there at all (`backgroundTitleTarget`, a status read). A model the owner chose
 * is run as it is, never swapped. The last try's answer or error is the title's.
 * Sibling: the engine's own title job (`title_job.rs` `AgentChain`). Called by
 * `useSubmitSession` with its own call as `run`; calls `noteTitleDefaultNotReady`,
 * `titleBackupTargets` and `appLog`.
 */
export async function runTitleJob<R>(
  target: TitleTarget,
  own: TitleTarget,
  run: (target: TitleTarget) => Promise<R>,
): Promise<R> {
  if (chosenText(target.harness)?.model) return run(target);
  if (!target.byDefault) noteTitleDefaultNotReady(target);
  const queue = target.byDefault
    ? [target, own, ...titleBackupTargets(own.harness)]
    : [target, ...titleBackupTargets(target.harness)];
  for (let i = 0; ; i += 1) {
    const tried = queue[i];
    const next = queue[i + 1];
    if (!next) return run(tried);
    let why: string;
    try {
      const done = await run(tried);
      if (done !== null) return done;
      why = "gave no usable answer";
    } catch (error) {
      why = error instanceof Error ? error.message : String(error);
    }
    const who = tried.byDefault
      ? `the default model ${titleModelDefault()?.label ?? tried.harness}`
      : targetName(tried);
    appLog(
      "background.fallback",
      `session title: ${who} could not write it (${why}), so this title uses ${targetName(next)}`,
    );
  }
}
