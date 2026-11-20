// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  bindCopilotSession,
  cancelCopilotTurn,
  forgetCopilotSession,
  respondCopilotApproval,
  sendCopilotTurn,
  steerCopilotTurn,
  stopCopilotSession,
} from "./copilot";
import { refreshCopilotCatalog } from "./copilotCatalog";
import { runCopilotTextPrompt, stopCopilotTextPrompt } from "./copilotText";
import { registerHarness, type HarnessAdapter } from "../../core/registry";

/** GitHub Copilot CLI as a harness (`copilot.ts`), registered with the others in `core/register.ts`. */
export const copilotAdapter: HarnessAdapter = {
  id: "copilot",
  live: true,
  sendTurn: sendCopilotTurn,
  steerTurn: steerCopilotTurn,
  cancelTurn: cancelCopilotTurn,
  respondApproval: respondCopilotApproval,
  stopSession: stopCopilotSession,
  forgetSession: forgetCopilotSession,
  bindSession: bindCopilotSession,
  refreshCatalog: refreshCopilotCatalog,
  // One-shot text (titles, Chat, Research's planning): `copilotText.ts`.
  runTextPrompt: runCopilotTextPrompt,
  stopTextPrompt: stopCopilotTextPrompt,
};

let registered = false;

export function ensureCopilotRegistered(): void {
  if (registered) return;
  registerHarness(copilotAdapter);
  registered = true;
}
