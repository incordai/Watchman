// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  buildThreadTitlePrompt,
  parseGeneratedSessionTitle,
  type GeneratedSessionTitle,
} from "../../../../features/sessions/model/sessionTitle";
import { runCodexTextPrompt } from "./codexText";

const TITLE_TIMEOUT_MS = 45_000;

/**
 * Codex app-server turn that returns a sidebar title, or null on failure.
 * Called through `generateHarnessTitle` (registry.ts) from `useSubmitSession`;
 * runs `runCodexTextPrompt` on `model`, the background model
 * chosen in Settings (`backgroundModel.ts`), or Codex's quick model when none is.
 */
export async function generateCodexSessionTitle(input: {
  sessionId: string;
  cwd: string;
  message: string;
  providerAccountId?: string;
  model?: string;
  modelSettings?: Record<string, string>;
}): Promise<GeneratedSessionTitle | null> {
  try {
    const output = await runCodexTextPrompt({
      cwd: input.cwd,
      providerAccountId: input.providerAccountId,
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
