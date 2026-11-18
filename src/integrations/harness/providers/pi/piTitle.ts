// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  buildThreadTitlePrompt,
  parseGeneratedSessionTitle,
  type GeneratedSessionTitle,
} from "../../../../features/sessions/model/sessionTitle";
import { OMP_FLAVOR, PI_FLAVOR, type PiFlavor } from "./piFlavor";
import { runTextPrompt } from "./piText";

const TITLE_TIMEOUT_MS = 45_000;

/**
 * A session's title from its first message, for Pi or omp. Called by
 * `generatePiSessionTitle` and `generateOmpSessionTitle` below; runs
 * `runTextPrompt` (piText.ts) on `model`, the background model chosen in
 * Settings (`backgroundModel.ts`), or the agent's quick model when none is.
 */
async function generateSessionTitle(
  flavor: PiFlavor,
  input: {
    sessionId: string;
    cwd: string;
    message: string;
    model?: string;
  },
): Promise<GeneratedSessionTitle | null> {
  try {
    const output = await runTextPrompt(flavor, {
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

/** Pi's title through `generateHarnessTitle` (registry.ts); calls `generateSessionTitle`. */
export function generatePiSessionTitle(input: {
  sessionId: string;
  cwd: string;
  message: string;
  model?: string;
}): Promise<GeneratedSessionTitle | null> {
  return generateSessionTitle(PI_FLAVOR, input);
}

/** omp's title through `generateHarnessTitle` (registry.ts); calls `generateSessionTitle`. */
export function generateOmpSessionTitle(input: {
  sessionId: string;
  cwd: string;
  message: string;
  model?: string;
}): Promise<GeneratedSessionTitle | null> {
  return generateSessionTitle(OMP_FLAVOR, input);
}
