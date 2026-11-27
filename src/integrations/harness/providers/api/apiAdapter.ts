// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { apiSourcesSnapshot, refreshApiSources, subscribeApiSources } from "../../../../features/settings/model/apiSources";
import { setHarnessModels } from "../../../../features/sessions/model/models";
import { registerHarness, type HarnessAdapter } from "../../core/registry";
import { apiChatModels, runApiTextPrompt } from "./apiText";

/*
 * The API services for the Chat window's one-shot replies (`apiText.ts`), the way Incord Mini answers there
 * (`local/localAdapter.ts`): no sessions, it is not in `HARNESSES`, and a turn sent to it anyway is refused rather than
 * dropped. Its models follow the engine's list of API services whose key is saved. Registered by `core/register.ts`.
 */

const CHAT_ONLY = "The API services answer in the Chat window only; pick a CLI agent for a session.";

const refuse = async (): Promise<void> => {
  throw new Error(CHAT_ONLY);
};
const nothing = async (): Promise<void> => {};

export const apiAdapter: HarnessAdapter = {
  id: "api",
  live: true,
  canSteer: false,
  sendTurn: refuse,
  steerTurn: refuse,
  cancelTurn: nothing,
  respondApproval: () => {},
  stopSession: nothing,
  forgetSession: nothing,
  bindSession: () => {},
  runTextPrompt: runApiTextPrompt,
};

/** Whether a service with a saved key lists a model to chat with; asks the engine again. Read by `core/availability.ts`. */
export async function apiChatAvailable(): Promise<boolean> {
  await refreshApiSources();
  return apiChatModels(apiSourcesSnapshot()).length > 0;
}

let registered = false;

export function ensureApiRegistered(): void {
  if (registered) return;
  registerHarness(apiAdapter);
  // The picker's list is the engine's, kept current as keys are saved and lists are read.
  const sync = () => setHarnessModels("api", apiChatModels(apiSourcesSnapshot()));
  subscribeApiSources(sync);
  sync();
  registered = true;
}
