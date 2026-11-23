// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ApprovalDecision } from "../../../integrations/harness/core/types";

/*
 * What a spoken "approve" or "deny" answers (voiceCommands.ts, VoiceButton.tsx): the newest decision read out to the owner
 * in voice mode, and only one they were told about, since the memory proxy may be deciding the rest. A decision is an agent's
 * approval in ANY session (a worker of an orchestration run as much as voice mode's own: the owner, 2026-11-23, heard none of
 * them) or an Incord decision card (IncordCardToasts.tsx). Kept in this light module so the notification modules that offer
 * a decision (notifications.ts, notificationSpeech.ts) need not load the agents' speech (turnSpeech.ts re-exports it).
 */

/** One decision the owner can answer by voice: `answer` acts on it and says whether it could. */
export type VoiceDecision = { key: string; answer: (decision: ApprovalDecision) => boolean };

let offered: VoiceDecision | null = null;
let respond: ((sessionId: string, requestId: number, decision: ApprovalDecision) => void) | null = null;

/** The approvals' answerer, the same the card's buttons use (app/hooks/useTurnControls.ts). */
export function setApprovalResponder(next: typeof respond) {
  respond = next;
}

/** An agent's approval as a decision: answered through the responder, false while there is none. */
export function approvalDecision(sessionId: string, requestId: number): VoiceDecision {
  return {
    key: `approval:${sessionId}:${requestId}`,
    answer: (decision) => {
      if (!respond) return false;
      respond(sessionId, requestId, decision);
      return true;
    },
  };
}

/** Read out to the owner: the next "approve" or "deny" answers this one. */
export function offerDecision(decision: VoiceDecision) {
  offered = decision;
}

export const offerApproval = (sessionId: string, requestId: number) => offerDecision(approvalDecision(sessionId, requestId));

/** Answered another way (a click, the proxy, a timeout): a later "approve" must not reach it. */
export function forgetDecision(key: string) {
  if (offered?.key === key) offered = null;
}

export const forgetApproval = (sessionId: string, requestId: number) => forgetDecision(approvalDecision(sessionId, requestId).key);

export const hasOfferedApproval = () => offered !== null;

/** The spoken answer; false when there is nothing to answer, so the words are ordinary speech. */
export function answerApprovalByVoice(decision: ApprovalDecision): boolean {
  if (!offered) return false;
  const current = offered;
  offered = null;
  return current.answer(decision);
}

export function resetVoiceDecisionsForTests() {
  offered = null;
  respond = null;
}
