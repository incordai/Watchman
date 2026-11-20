// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  gitRangeContext,
  gitStagedContext,
} from "../../../../platform/tauri/fs";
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
import { runClaudeTextPrompt } from "./claudeText";

const GIT_TIMEOUT_MS = 90_000;

/**
 * A commit message for the staged changes. Called through
 * `generateHarnessCommitMessage` (registry.ts) from `textHarness.ts`
 * generateCommitMessage; reads `gitStagedContext` and runs
 * `runClaudeTextPrompt` on `model`, the background model chosen in Settings
 * (`backgroundModel.ts`), or Claude's quick model (Haiku, claudeText.ts
 * pickTextModel) when none is.
 */
export async function generateClaudeCommitMessage(
  cwd: string,
  signal?: AbortSignal,
  model?: string,
  /** The effort to run at (`backgroundEffort.ts`): `{ effort }`, passed to Claude as given. */
  modelSettings?: Record<string, string>,
): Promise<string> {
  signal?.throwIfAborted();
  const context = await gitStagedContext(cwd);
  signal?.throwIfAborted();
  const output = await runClaudeTextPrompt({
    cwd,
    model,
    modelSettings,
    noTools: true,
    prompt: buildCommitMessagePrompt({
      branch: context.branch,
      stagedSummary: context.summary,
      stagedPatch: context.patch,
    }),
    timeoutMs: GIT_TIMEOUT_MS,
    signal,
  });
  const parsed = parseCommitMessage(output);
  if (parsed) return formatCommitMessage(parsed);
  const snippet = output.trim().replace(/\s+/g, " ").slice(0, 240);
  throw new Error(
    snippet
      ? `Could not generate a commit message. Model replied: ${snippet}`
      : "Could not generate a commit message. Claude Code returned no text.",
  );
}

/**
 * A pull request's title and body for the branch. Called through
 * `generateHarnessPrContent` (registry.ts) from `textHarness.ts`
 * generatePrContent; reads `gitRangeContext` and runs `runClaudeTextPrompt`
 * on `model` (as `generateClaudeCommitMessage`).
 */
export async function generateClaudePrContent(
  cwd: string,
  model?: string,
  modelSettings?: Record<string, string>,
): Promise<(PrContent & { base: string; head: string }) | null> {
  const range = await gitRangeContext(cwd);
  let parsed: PrContent | null = null;
  try {
    const output = await runClaudeTextPrompt({
      cwd,
      model,
      modelSettings,
      noTools: true,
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
  const title =
    parsed?.title ||
    range.commitSummary.split(/\r?\n/)[0]?.trim() ||
    `Update ${range.head}`;
  return {
    title,
    body: parsed?.body || range.commitSummary.trim(),
    base: range.base,
    head: range.head,
  };
}

/**
 * A branch name from a session's first message. Called through
 * `generateHarnessBranchName` (registry.ts) from `useSubmitSession`; runs `runClaudeTextPrompt` on `model` (as
 * `generateClaudeCommitMessage`).
 */
export async function generateClaudeBranchName(
  cwd: string,
  message: string,
  model?: string,
  modelSettings?: Record<string, string>,
): Promise<string | null> {
  try {
    const output = await runClaudeTextPrompt({
      cwd,
      model,
      modelSettings,
      noTools: true,
      prompt: buildBranchNamePrompt(message),
      timeoutMs: GIT_TIMEOUT_MS,
    });
    return parseBranchName(output);
  } catch (error) {
    console.debug("[watchman] branch name", error);
    return null;
  }
}
