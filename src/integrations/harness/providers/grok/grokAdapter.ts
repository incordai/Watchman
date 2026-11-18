// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  bindGrokSession,
  cancelGrokTurn,
  compactGrokContext,
  forgetGrokSession,
  respondGrokApproval,
  respondGrokQuestion,
  sendGrokTurn,
  steerGrokTurn,
  stopGrokSession,
} from "./grok";
import { refreshGrokCatalog } from "./grokCatalog";
import {
  generateGrokBranchName,
  generateGrokCommitMessage,
  generateGrokPrContent,
} from "./grokGit";
import { generateGrokSessionTitle } from "./grokTitle";
import {
  runGrokTextPrompt,
  stopGrokTextPrompt,
  warmupGrokText,
} from "./grokText";
import { registerHarness, type HarnessAdapter } from "../../core/registry";

export const grokAdapter: HarnessAdapter = {
  id: "grok",
  live: true,
  canSteer: false,
  sendTurn: sendGrokTurn,
  compactContext: compactGrokContext,
  steerTurn: steerGrokTurn,
  cancelTurn: cancelGrokTurn,
  respondApproval: respondGrokApproval,
  respondQuestion: respondGrokQuestion,
  stopSession: stopGrokSession,
  forgetSession: forgetGrokSession,
  bindSession: bindGrokSession,
  refreshCatalog: refreshGrokCatalog,
  generateTitle: generateGrokSessionTitle,
  generateCommitMessage: generateGrokCommitMessage,
  generatePrContent: generateGrokPrContent,
  generateBranchName: generateGrokBranchName,
  warmupText: warmupGrokText,
  runTextPrompt: runGrokTextPrompt,
  stopTextPrompt: stopGrokTextPrompt,
};

let registered = false;

export function ensureGrokRegistered(): void {
  if (registered) return;
  registerHarness(grokAdapter);
  registered = true;
}
