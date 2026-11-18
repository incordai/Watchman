// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { generateLocalSessionTitle } from "./localJobs";
import { runLocalTextPrompt } from "./localText";
import { registerHarness, type HarnessAdapter } from "../../core/registry";

/*
 * Incord Mini on this PC, for the Chat window's one-shot replies
 * (`chat/ui/ChatPage.tsx` → `runHarnessTextPrompt` → `runTextPrompt`) and for
 * session titles, which run on it unless the owner chose another model (the
 * owner, 2026-11-10: titles only; `localJobs.ts`, `core/textHarness.ts`). It has no sessions: nothing
 * lists it as a session provider (it is not in `HARNESSES`), and a turn sent to
 * it anyway is refused rather than dropped. Registered with the rest by
 * `core/register.ts`.
 */

const CHAT_ONLY = "Incord Mini answers in the Chat window only; pick Claude, Codex or agy for a session.";

const refuse = async (): Promise<void> => {
  throw new Error(CHAT_ONLY);
};
const nothing = async (): Promise<void> => {};

export const localAdapter: HarnessAdapter = {
  id: "local",
  live: true,
  canSteer: false,
  sendTurn: refuse,
  steerTurn: refuse,
  cancelTurn: nothing,
  respondApproval: () => {},
  stopSession: nothing,
  forgetSession: nothing,
  bindSession: () => {},
  runTextPrompt: runLocalTextPrompt,
  generateTitle: generateLocalSessionTitle,
};

let registered = false;

export function ensureLocalRegistered(): void {
  if (registered) return;
  registerHarness(localAdapter);
  registered = true;
}
