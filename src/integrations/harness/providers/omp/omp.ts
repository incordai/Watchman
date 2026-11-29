// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  bindSession,
  cancelTurn,
  compactContext,
  forgetSession,
  respondApproval,
  rewindLastTurn,
  sendTurn,
  setPiBinaryResolver as setFlavorBinaryResolver,
  steerTurn,
  stopSession,
} from "../pi/piFamily";
import { OMP_FLAVOR } from "../pi/piFlavor";
import type {
  ApprovalDecider,
  ApprovalDecision,
  CompactContextInput,
  RewindLastTurnInput,
  RewindLastTurnResult,
  SendTurnInput,
  SteerTurnInput,
} from "../../core/types";

/**
 * Live omp (oh-my-pi) adapter. Spawns `omp --mode rpc` with the user's config
 * and extensions loaded (no `--no-extensions`), so plugins in `~/.omp/agent`
 * keep working; TUI-only widgets do not appear in Watchman. omp is a fork of
 * Pi and speaks the same RPC protocol, so both run on the `piFamily` core.
 */
export function sendOmpTurn(input: SendTurnInput): Promise<void> {
  return sendTurn(OMP_FLAVOR, input);
}

export function compactOmpContext(input: CompactContextInput): Promise<void> {
  return compactContext(OMP_FLAVOR, input);
}

export function rewindOmpLastTurn(
  input: RewindLastTurnInput,
): Promise<RewindLastTurnResult> {
  return rewindLastTurn(OMP_FLAVOR, input);
}

export function steerOmpTurn(input: SteerTurnInput): Promise<void> {
  return steerTurn(OMP_FLAVOR, input);
}

/**
 * Topic: live approval and question responder status
 * Forwards OMP approval decisions and returns whether a live pending request accepted it.
 */
export function respondOmpApproval(
  sessionId: string,
  requestId: number,
  decision: ApprovalDecision,
  decidedBy?: ApprovalDecider,
): boolean {
  return respondApproval(OMP_FLAVOR, sessionId, requestId, decision, decidedBy);
}

export function cancelOmpTurn(sessionId: string): Promise<void> {
  return cancelTurn(OMP_FLAVOR, sessionId);
}

export function stopOmpSession(sessionId: string): Promise<void> {
  return stopSession(OMP_FLAVOR, sessionId);
}

export function forgetOmpSession(sessionId: string): Promise<void> {
  return forgetSession(OMP_FLAVOR, sessionId);
}

export function bindOmpSession(
  threadId: string,
  providerSessionId: string,
  cwd: string,
): void {
  bindSession(OMP_FLAVOR, threadId, providerSessionId, cwd);
}

/** Test seam. */
export function setOmpBinaryResolver(
  fn: () => Promise<{ path: string }>,
): void {
  setFlavorBinaryResolver(OMP_FLAVOR, fn);
}
