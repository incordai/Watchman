// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { HARNESS_LABEL } from "../../sessions/model/session";
import { chatWorkspaceDir } from "../../chat/model/chatWorkspace";
import { pickBackgroundText } from "../../../integrations/harness/core/textHarness";
import { runHarnessTextPrompt } from "../../../integrations/harness/core/registry";
import { isHarnessAvailable } from "../../../integrations/harness/core/availabilityState";
import {
  localMaxPromptTokens,
  localModelAvailable,
  runLocalTextPrompt,
} from "../../../integrations/harness/providers/local/localText";
import type { Summariser } from "./aboutYou";

/*
 * Who can read a spoken note about the owner (aboutYou.ts), in the order the
 * app uses elsewhere for a small background job: the background model the
 * owner chose in Settings › Providers, else Watchman's automatic pick
 * (`pickBackgroundText`: Claude or another connected agent, in its isolated,
 * read-only text prompt in chat's own empty folder), and then Incord Mini on
 * this computer (`runLocalTextPrompt`, as the hourly news job asks it). A model
 * that isn't there or doesn't answer is simply the next one tried.
 */

/** A connected agent reads a long note in a few requests. */
const AGENT_NOTE_CHARS = 16_000;
const AGENT_TIMEOUT_MS = 90_000;
const MINI_TIMEOUT_MS = 180_000;
/** What Incord Mini's request holds besides the note (the instructions around it), in tokens. */
const MINI_PROMPT_OVERHEAD_TOKENS = 450;
/** Characters per token for the worst text Incord Mini reads (Hindi: 1.35, `chatPrompt.ts`). */
const MINI_CHARS_PER_TOKEN = 1.3;
const MINI_MIN_NOTE_CHARS = 400;

/** How many characters of a note Incord Mini takes in one request at `promptTokens`. */
export function miniNoteChars(promptTokens: number): number {
  return Math.max(MINI_MIN_NOTE_CHARS, Math.floor((promptTokens - MINI_PROMPT_OVERHEAD_TOKENS) * MINI_CHARS_PER_TOKEN));
}

/** The models that can be asked now, best first; empty when none is connected (a clean install). */
export async function defaultSummarisers(): Promise<Summariser[]> {
  const found: Summariser[] = [];
  const picked = pickBackgroundText();
  if (picked && isHarnessAvailable(picked.harness)) {
    found.push({
      name: HARNESS_LABEL[picked.harness] ?? picked.harness,
      maxChars: AGENT_NOTE_CHARS,
      ask: async (prompt) =>
        runHarnessTextPrompt({
          harness: picked.harness,
          cwd: await chatWorkspaceDir(),
          model: picked.model,
          modelSettings: picked.modelSettings,
          prompt,
          intent: "plan",
          timeoutMs: AGENT_TIMEOUT_MS,
        }),
    });
  }
  if (await localModelAvailable().catch(() => false)) {
    const tokens = await localMaxPromptTokens().catch(() => 0);
    found.push({
      name: "Incord Mini",
      maxChars: miniNoteChars(tokens || 1_024),
      ask: (prompt) => runLocalTextPrompt({ cwd: "", prompt, timeoutMs: MINI_TIMEOUT_MS, capTimeoutMs: MINI_TIMEOUT_MS }),
    });
  }
  return found;
}
