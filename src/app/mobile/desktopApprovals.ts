// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import type { ApprovalDecision } from "../../integrations/harness";
import type { Session } from "../../features/sessions/model/session";

/*
 * Allow and Deny from a phone on a turn the desktop window is running.
 *
 * The window runs its agents' turns itself, and a tool call waiting on the
 * owner waits there, on the window's own request id (`integrations/harness`,
 * e.g. `providers/claude/claude.ts` waitApproval). The phone sees the request
 * as the window streams the turn (`sessionStream.ts` mergeStreamed) and shows
 * it as an Approval card (`features/sessions/ui/ApprovalToasts.tsx`), but its
 * tab holds no such turn: answered there, the harness found nothing waiting
 * and the tap did nothing (Ravi, 2026-11-02: Allow did nothing on the iPhone
 * and the iPad). So the phone sends the answer to the desktop
 * (`sendApprovalToDesktop`, bridge route `session_answer_approval`,
 * `src-tauri/src/runtime/turn_answers.rs`), which hands it to the window as
 * APPROVAL_ANSWER, and the window answers it as if Allow or Deny had been
 * pressed there (`useDesktopApprovalAnswers`). Both ends are wired in
 * `app/hooks/useTurnControls.ts` onApproval. A turn the phone started itself
 * runs in its own tab and is answered there, as on the desktop.
 */

/** The window event a device's answer arrives as (`turn_answers.rs` APPROVAL_ANSWER). */
export const APPROVAL_ANSWER = "watchman:approval-answer";

export type ApprovalAnswer = { sessionId: string; requestId: number; decision: ApprovalDecision };

/**
 * Whether this page holds the turn an approval of `session` waits on. The
 * desktop window holds every turn it shows. A web client holds only the turns
 * it started: those are busy in its own state, while a turn it watches the
 * desktop run never is (`liveSessions.ts`: a stored session is never busy,
 * and the desktop's running state is only drawn, `withDesktopLive`).
 */
export function holdsTurn(session: Pick<Session, "busy">, webClient: boolean): boolean {
  return !webClient || session.busy === true;
}

/** The phone's answer, sent to the window that holds the turn. */
export function sendApprovalToDesktop(answer: ApprovalAnswer): Promise<void> {
  return invoke<void>("session_answer_approval", answer);
}

/** The answer in an APPROVAL_ANSWER payload, or null when it is not one. */
export function readApprovalAnswer(payload: unknown): ApprovalAnswer | null {
  const value = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  if (!value || typeof value.sessionId !== "string" || !value.sessionId) return null;
  if (typeof value.requestId !== "number" || !Number.isInteger(value.requestId)) return null;
  if (value.decision !== "allow" && value.decision !== "deny") return null;
  return { sessionId: value.sessionId, requestId: value.requestId, decision: value.decision };
}

/** The desktop window: answers the approvals a device sends it with `answer`. */
export function useDesktopApprovalAnswers(enabled: boolean, answer: (given: ApprovalAnswer) => void): void {
  const answerRef = useRef(answer);
  answerRef.current = answer;
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let unlisten: (() => void) | null = null;
    void listen(APPROVAL_ANSWER, (event) => {
      const given = readApprovalAnswer(event.payload);
      if (given) answerRef.current(given);
    }).then(
      (stop) => {
        if (stopped) stop();
        else unlisten = stop;
      },
      () => undefined,
    );
    return () => {
      stopped = true;
      unlisten?.();
    };
  }, [enabled]);
}
