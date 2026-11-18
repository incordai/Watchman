// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  buildThreadTitlePrompt,
  parseGeneratedSessionTitle,
  type GeneratedSessionTitle,
} from "../../../../features/sessions/model/sessionTitle";
import { runCursorTextPrompt } from "./cursorText";

const TITLE_TIMEOUT_MS = 45_000;

export function stopCursorTitleGeneration(_sessionId: string): Promise<void> {
  return Promise.resolve();
}

/**
 * Cursor ACP turn that returns a sidebar title, or null on failure. Called
 * through `generateHarnessTitle` (registry.ts) from `useSubmitSession`; runs `runCursorTextPrompt` on `model`, the background model
 * chosen in Settings (`backgroundModel.ts`), or Cursor's quick model when none is.
 */
export async function generateCursorSessionTitle(input: {
  sessionId: string;
  cwd: string;
  message: string;
  model?: string;
}): Promise<GeneratedSessionTitle | null> {
  try {
    const output = await runCursorTextPrompt({
      cwd: input.cwd,
      model: input.model,
      prompt: buildThreadTitlePrompt(input.message),
      timeoutMs: TITLE_TIMEOUT_MS,
    });
    return parseGeneratedSessionTitle(output, input.message);
  } catch (error) {
    console.debug("[watchman] session title", error);
    return null;
  }
}
