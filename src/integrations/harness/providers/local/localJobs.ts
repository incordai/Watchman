// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { limitSection } from "../../../../shared/lib/jsonText";
import {
  buildThreadTitlePrompt,
  parseGeneratedSessionTitle,
  type GeneratedSessionTitle,
} from "../../../../features/sessions/model/sessionTitle";
import { runLocalTextPrompt } from "./localText";

/*
 * Session titles on the engine's own model (Incord Mini, on this machine), as the
 * agent CLIs write them (`providers/claude/claudeTitle.ts`), with the same prompt
 * and parser. This is the title job's default (the owner, 2026-11-10: titles only;
 * `textHarness.ts` backgroundTitleTarget, `backgroundModel.ts` titleModelDefault).
 * Commit messages, pull request text and branch names are not written here.
 *
 * The model reads a short prompt (4,096 tokens on the GPU, 1,024 on the
 * processor), so only the start of a long message is sent: a title needs no more.
 * A title it cannot write (an answer that is no title, a refusal, a timeout) fails
 * here, and `textHarness.ts` runTitleJob writes it again on the session's own
 * agent and says so in the log.
 *
 * Registered with the local provider by `localAdapter.ts`.
 */

/** One title may take this long before it is given up on and left to the session's own agent. */
const TITLE_TIMEOUT_MS = 120_000;
/** A title is written from the start of a message; the rest adds nothing. */
const TITLE_MESSAGE_CHARS = 3_000;

/**
 * A session's title from its first message. Called through
 * `generateHarnessTitle` (registry.ts) from `textHarness.ts` runTitleJob (by
 * `useSubmitSession`); asks `runLocalTextPrompt`. Null when the answer is no title.
 */
export async function generateLocalSessionTitle(input: {
  cwd: string;
  message: string;
}): Promise<GeneratedSessionTitle | null> {
  const output = await runLocalTextPrompt({
    cwd: input.cwd,
    prompt: buildThreadTitlePrompt(limitSection(input.message, TITLE_MESSAGE_CHARS)),
    timeoutMs: TITLE_TIMEOUT_MS,
    capTimeoutMs: TITLE_TIMEOUT_MS,
  });
  return parseGeneratedSessionTitle(output, input.message);
}
