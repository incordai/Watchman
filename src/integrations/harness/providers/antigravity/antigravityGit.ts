// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { gitRangeContext, gitStagedContext } from "../../../../platform/tauri/fs";
import {
  buildBranchNamePrompt,
  buildCommitMessagePrompt,
  buildPrContentPrompt,
  formatCommitMessage,
  parseBranchName,
  parseCommitMessage,
  parsePrContent,
  type PrContent,
} from "../../../../features/source-control/model/gitText";
import {
  buildThreadTitlePrompt,
  parseGeneratedSessionTitle,
  type GeneratedSessionTitle,
} from "../../../../features/sessions/model/sessionTitle";
import { runAntigravityTextPrompt } from "./antigravityText";

/*
 * ANTIGRAVITY'S BACKGROUND TEXT (parity row 5, 2026-11-17): a session's title, a commit message, PR text and a
 * branch name, through its `agy` CLI text runner (`antigravityText.ts`), which exists on every OS. The same jobs
 * as Grok's (`grokTitle.ts`, `grokGit.ts`), so an agy-only machine has all of them. Called through the registry's
 * `generateHarness*` functions on the background model (`textHarness.ts` pickBackgroundText).
 */

const TITLE_TIMEOUT_MS = 45_000;
const GIT_TIMEOUT_MS = 60_000;

/** A session's title from its first message, or null when agy cannot write one. */
export async function generateAntigravitySessionTitle(input: {
  sessionId: string;
  cwd: string;
  message: string;
  model?: string;
  /** The effort (`backgroundEffort.ts`): `{ effort }`, folded into the `--model` id by antigravityText.ts agyModelArg. */
  modelSettings?: Record<string, string>;
}): Promise<GeneratedSessionTitle | null> {
  try {
    const output = await runAntigravityTextPrompt({
      cwd: input.cwd,
      model: input.model,
      modelSettings: input.modelSettings,
      prompt: buildThreadTitlePrompt(input.message),
      timeoutMs: TITLE_TIMEOUT_MS,
    });
    return parseGeneratedSessionTitle(output, input.message);
  } catch (error) {
    console.debug("[watchman] session title", error);
    return null;
  }
}

/** A commit message for the staged changes; throws with what agy answered when it is not one. */
export async function generateAntigravityCommitMessage(
  cwd: string,
  signal?: AbortSignal,
  model?: string,
  modelSettings?: Record<string, string>,
): Promise<string> {
  signal?.throwIfAborted();
  const context = await gitStagedContext(cwd);
  signal?.throwIfAborted();
  const output = await runAntigravityTextPrompt({
    cwd,
    model,
    modelSettings,
    prompt: buildCommitMessagePrompt({ branch: context.branch, stagedSummary: context.summary, stagedPatch: context.patch }),
    timeoutMs: GIT_TIMEOUT_MS,
    signal,
  });
  const parsed = parseCommitMessage(output);
  if (parsed) return formatCommitMessage(parsed);
  const snippet = output.trim().replace(/\s+/g, " ").slice(0, 240);
  throw new Error(snippet ? `Could not generate a commit message. Model replied: ${snippet}` : "Could not generate a commit message. Antigravity returned no text.");
}

/** A pull request's title and body for the branch; the commits stand in when agy cannot write them. */
export async function generateAntigravityPrContent(
  cwd: string,
  model?: string,
  modelSettings?: Record<string, string>,
): Promise<(PrContent & { base: string; head: string }) | null> {
  const range = await gitRangeContext(cwd);
  let parsed: PrContent | null = null;
  try {
    const output = await runAntigravityTextPrompt({
      cwd,
      model,
      modelSettings,
      prompt: buildPrContentPrompt({
        baseBranch: range.base,
        headBranch: range.head,
        commitSummary: range.commitSummary,
        diffSummary: range.diffSummary,
        diffPatch: range.diffPatch,
      }),
      timeoutMs: GIT_TIMEOUT_MS,
    });
    parsed = parsePrContent(output);
  } catch (error) {
    console.debug("[watchman] pr content", error);
  }
  const title = parsed?.title || range.commitSummary.split(/\r?\n/)[0]?.trim() || `Update ${range.head}`;
  return { title, body: parsed?.body || range.commitSummary.trim(), base: range.base, head: range.head };
}

/** A branch name from a session's first message, or null when agy cannot write one. */
export async function generateAntigravityBranchName(
  cwd: string,
  message: string,
  model?: string,
  modelSettings?: Record<string, string>,
): Promise<string | null> {
  try {
    const output = await runAntigravityTextPrompt({ cwd, model, modelSettings, prompt: buildBranchNamePrompt(message), timeoutMs: GIT_TIMEOUT_MS });
    return parseBranchName(output);
  } catch (error) {
    console.debug("[watchman] branch name", error);
    return null;
  }
}
