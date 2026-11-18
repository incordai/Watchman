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
import { runCursorTextPrompt, stopCursorTextPrompt } from "./cursorText";

const GIT_TIMEOUT_MS = 60_000;

export function stopCursorGitText(): Promise<void> {
  return stopCursorTextPrompt();
}

/**
 * A commit message for the staged changes. Called through
 * `generateHarnessCommitMessage` (registry.ts) from `textHarness.ts`
 * generateCommitMessage; reads `gitStagedContext` and runs
 * `runCursorTextPrompt` on `model`, the background model chosen in Settings
 * (`backgroundModel.ts`), or Cursor's own quick model when none is.
 */
export async function generateCursorCommitMessage(
  cwd: string,
  signal?: AbortSignal,
  model?: string,
): Promise<string> {
  signal?.throwIfAborted();
  const context = await gitStagedContext(cwd);
  signal?.throwIfAborted();
  const output = await runCursorTextPrompt({
    cwd,
    model,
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
      : "Could not generate a commit message. Cursor returned no text.",
  );
}

/**
 * A pull request's title and body for the branch. Called through
 * `generateHarnessPrContent` (registry.ts) from `textHarness.ts`
 * generatePrContent; reads `gitRangeContext` and runs `runCursorTextPrompt`
 * on `model` (as `generateCursorCommitMessage`).
 */
export async function generateCursorPrContent(
  cwd: string,
  model?: string,
): Promise<(PrContent & { base: string; head: string }) | null> {
  const range = await gitRangeContext(cwd);
  let parsed: PrContent | null = null;
  try {
    const output = await runCursorTextPrompt({
      cwd,
      model,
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
 * `generateHarnessBranchName` (registry.ts) from `useSubmitSession`; runs `runCursorTextPrompt` on `model` (as
 * `generateCursorCommitMessage`).
 */
export async function generateCursorBranchName(
  cwd: string,
  message: string,
  model?: string,
): Promise<string | null> {
  try {
    const output = await runCursorTextPrompt({
      cwd,
      model,
      prompt: buildBranchNamePrompt(message),
      timeoutMs: GIT_TIMEOUT_MS,
    });
    return parseBranchName(output);
  } catch (error) {
    console.debug("[watchman] branch name", error);
    return null;
  }
}
