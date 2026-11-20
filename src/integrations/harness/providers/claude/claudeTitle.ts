// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  buildThreadTitlePrompt,
  parseGeneratedSessionTitle,
  type GeneratedSessionTitle,
} from "../../../../features/sessions/model/sessionTitle";
import { runClaudeTextPrompt } from "./claudeText";

const TITLE_TIMEOUT_MS = 45_000;

/**
 * A session's title from its first message. Called through
 * `generateHarnessTitle` (registry.ts) from `useSubmitSession`;
 * runs `runClaudeTextPrompt` on `model`, the background model chosen in
 * Settings (`backgroundModel.ts`), or Claude's quick model when none is.
 */
export async function generateClaudeSessionTitle(input: {
  sessionId: string;
  cwd: string;
  message: string;
  providerAccountId?: string;
  model?: string;
  modelSettings?: Record<string, string>;
}): Promise<GeneratedSessionTitle | null> {
  try {
    const output = await runClaudeTextPrompt({
      cwd: input.cwd,
      providerAccountId: input.providerAccountId,
      model: input.model,
      modelSettings: input.modelSettings,
      prompt: buildThreadTitlePrompt(input.message),
      timeoutMs: TITLE_TIMEOUT_MS,
      noTools: true,
    });
    return parseGeneratedSessionTitle(output, input.message);
  } catch (error) {
    console.debug("[watchman] session title", error);
    return null;
  }
}
