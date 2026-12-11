// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import { roadmapStop } from "../../features/projects/model/roadmapFlow";
import { noteOwnerStop } from "../../features/sessions/model/heartbeat";
import { cancelTurnSpeech, setApprovalResponder } from "../../features/voice/model/turnSpeech";
import { setInlineApprovalHandler } from "../../features/notifications/model/inlineCardClaims";
import { sessionWorkCwd, type Session } from "../../features/sessions/model/session";
import {
  completeHandoff,
  isPreparingHandoff,
  sessionChildHarnesses,
} from "../../features/sessions/model/handoff";
import { notifyReviewChanged } from "../../features/sessions/model/checkpoint";
import { nudgeWatchedFiles } from "../../features/files/model/fileWatch";
import {
  deferUnhandledEscape,
  focusedBusyAgentSessionId,
  shouldStopFocusedTurnOnEscape,
} from "../../features/workspace/model/tabKeys";
import type { WorkspaceTab } from "../../features/workspace/model/layout";
import { useMinimizeToBar } from "../../features/minibar/hooks/useMinimizeToBar";
import type { Submit } from "../workspaceSubmit";
import { replyToQuestion } from "../model/questionReply";
import { applyHarnessEvent, closeMessageCard } from "../../integrations/harness/core/apply";
import {
  cancelHarnessTurn,
  keepHarnessQuestionOpen,
  respondHarnessApproval,
  respondHarnessQuestion,
  stopStreaming,
  type ApprovalDecision,
  type UserQuestionReply,
} from "../../integrations/harness";
import { notifyGitChanged } from "../../platform/tauri/fs";
import { isWebClient } from "../../platform/web/mode";
import { clearError, reportError } from "../../features/notifications/model/errorNotices";
import { holdsTurn, sendApprovalToDesktop, useDesktopApprovalAnswers } from "../mobile/desktopApprovals";
import { nudgeWorkspace } from "../workspaceToolEvents";
import type { useSessionOpening } from "./useSessionOpening";

/*
 * STOPPING A TURN AND ANSWERING ITS ASKS (`App.tsx` Workspace): stopping a
 * session's turn (an orchestration lead's stop goes through the orchestrator;
 * a handoff being written completes; queued messages pause), Escape stopping
 * the focused busy agent once no other surface claimed the key, approvals and
 * question replies sent to the agent, the minimized floating bar taking them
 * too (`useMinimizeToBar`), and opening the session an approval belongs to
 * (a worker's opens its lead, with the worker inspected).
 */

type SessionOpening = ReturnType<typeof useSessionOpening>;

export type TurnControlsInput = {
  sessions: Session[];
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  turnGen: MutableRefObject<Map<string, number>>;
  flushHarnessEvents: () => void;
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  activeTabIdRef: MutableRefObject<string>;
  projectTerminalFocusedRef: { readonly current: boolean };
  setInspectedWorkerId: Dispatch<SetStateAction<string | null>>;
  focusOpenSession: SessionOpening["focusOpenSession"];
  onSelectHistorySession: SessionOpening["onSelectHistorySession"];
  /** The owner's send (`useSessionLaunch.ts`): the answer to a card answered by message. */
  onSubmit: Submit;
};

function settleStoppedSessionState(s: Session): Session {
  // A card answered by message closes with the owner's Stop; nothing is sent.
  const stopped = closeMessageCard(stopStreaming(s), "cancelled");
  const completed = isPreparingHandoff(stopped) ? completeHandoff(stopped) : stopped;
  const ready = { ...completed, worktreePreparing: undefined };
  if (!ready.queuedMessages?.length) return ready;

  const text = ready.queuedMessages
    .map((message) => message.text.trim())
    .filter(Boolean)
    .join("\n\n");
  const imagePaths = ready.queuedMessages.flatMap((message) =>
    message.attachments
      .map((attachment) => attachment.path)
      .filter((path): path is string => Boolean(path)),
  );
  return {
    ...ready,
    queuedMessages: undefined,
    queueStatus: undefined,
    editingQueuedMessageId: undefined,
    ...(text || imagePaths.length
      ? {
          restoredDraft: {
            id: Date.now(),
            text,
            ...(imagePaths.length ? { imagePaths } : {}),
          },
        }
      : {}),
  };
}

function executeStopTurn(
  input: TurnControlsInput,
  sessionId: string,
  managed: boolean,
): void {
  if (!managed) {
    noteOwnerStop(sessionId);
    const owned = input.sessionsRef.current.find((entry) => entry.id === sessionId);
    if (owned && !owned.inboxAsk && !owned.orchestrationLeadId) {
      void roadmapStop(sessionWorkCwd(owned));
    }
    const stopping = orchestrator.stopForSession(sessionId);
    if (stopping) {
      void stopping.catch(console.error);
      return;
    }
  }
  const session = input.sessionsRef.current.find((s) => s.id === sessionId);
  input.turnGen.current.set(sessionId, (input.turnGen.current.get(sessionId) ?? 0) + 1);
  cancelTurnSpeech(sessionId);
  input.flushHarnessEvents();
  if (session) {
    for (const id of sessionChildHarnesses(session)) {
      void cancelHarnessTurn(id, sessionId);
    }
  }
  input.setSessions((prev) =>
    prev.map((s) => (s.id === sessionId ? settleStoppedSessionState(s) : s)),
  );
  notifyReviewChanged(sessionId);
  if (session) {
    nudgeWorkspace(sessionWorkCwd(session));
    notifyGitChanged();
    nudgeWatchedFiles();
    window.setTimeout(() => nudgeWatchedFiles(), 150);
  }
}

function useEscapeToStopTurn(
  input: TurnControlsInput,
  onStop: (sessionId: string, managed?: boolean) => void,
): void {
  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const inTerminal = Boolean(target?.closest(".watchman-terminal"));
      const activeTabId = input.activeTabIdRef.current;
      const sessionId = focusedBusyAgentSessionId(
        activeTabId,
        input.tabsRef.current,
        input.sessionsRef.current,
        input.projectTerminalFocusedRef.current,
      );
      if (
        !sessionId ||
        !shouldStopFocusedTurnOnEscape(event, { inTerminal, focusedSessionBusy: true })
      ) {
        return;
      }
      deferUnhandledEscape(event, () => {
        const stillFocusedSessionId = focusedBusyAgentSessionId(
          input.activeTabIdRef.current,
          input.tabsRef.current,
          input.sessionsRef.current,
          input.projectTerminalFocusedRef.current,
        );
        if (input.activeTabIdRef.current !== activeTabId || stillFocusedSessionId !== sessionId) {
          return;
        }
        onStop(sessionId);
      });
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [onStop]);
}

function executeApprovalResponse(
  input: TurnControlsInput,
  sessionId: string,
  requestId: number,
  decision: ApprovalDecision,
): void {
  const session = input.sessionsRef.current.find((s) => s.id === sessionId);
  if (!session || session.worktreeRemoved) return;
  if (holdsTurn(session, isWebClient())) {
    const handled = respondHarnessApproval(
      session.harness,
      sessionId,
      requestId,
      decision,
      "owner",
    );
    if (!handled) {
      input.setSessions((prev) =>
        prev.map((entry) =>
          entry.id === sessionId
            ? applyHarnessEvent(entry, {
                type: "approval.resolved",
                requestId,
                decision: "cancelled",
              })
            : entry,
        ),
      );
    }
    return;
  }
  const errorKey = `approval:${sessionId}:${requestId}`;
  sendApprovalToDesktop({ sessionId, requestId, decision }).then(
    () => clearError(errorKey),
    (reason: unknown) =>
      reportError(errorKey, "Couldn't send your answer to the desktop", {
        say: "Your answer did not reach your computer. Check that Watchman is running there, then answer again.",
        details: String(reason),
      }),
  );
}

function openApprovalOwnerSession(input: TurnControlsInput, sessionId: string): void {
  const parentId =
    input.sessionsRef.current.find((session) => session.id === sessionId)
      ?.orchestrationLeadId ?? orchestrator.forSession(sessionId)?.leadId;
  if (parentId && parentId !== sessionId) {
    input.setInspectedWorkerId(sessionId);
    if (!input.focusOpenSession(parentId)) void input.onSelectHistorySession(parentId);
    return;
  }
  if (!input.focusOpenSession(sessionId)) void input.onSelectHistorySession(sessionId);
}

export function useTurnControls(input: TurnControlsInput) {
  const onStop = useCallback(
    (sessionId: string, managed = false) => executeStopTurn(input, sessionId, managed),
    [input.flushHarnessEvents],
  );

  useEscapeToStopTurn(input, onStop);

  const onApproval = useCallback(
    (sessionId: string, requestId: number, decision: ApprovalDecision) =>
      executeApprovalResponse(input, sessionId, requestId, decision),
    [],
  );

  useDesktopApprovalAnswers(!isWebClient(), ({ sessionId, requestId, decision }) =>
    onApproval(sessionId, requestId, decision),
  );

  useEffect(() => {
    setApprovalResponder(onApproval);
    setInlineApprovalHandler(onApproval);
    return () => {
      setApprovalResponder(null);
      setInlineApprovalHandler(null);
    };
  }, [onApproval]);

  const onQuestionReply = useCallback(
    (sessionId: string, requestId: number, reply: UserQuestionReply) => {
      const session = input.sessionsRef.current.find((s) => s.id === sessionId);
      if (!session || session.worktreeRemoved) return;
      replyToQuestion(session, requestId, reply, {
        setSessions: input.setSessions,
        send: (text) =>
          input.onSubmit(sessionId, text, [], {
            origin: "owner",
            ...(session.orchestrationLeadId ? { managed: true } : {}),
          }),
        respond: () =>
          respondHarnessQuestion(session.harness, sessionId, requestId, reply, "owner"),
      });
    },
    [input.onSubmit],
  );

  useMinimizeToBar(input.sessions, { onApproval, onQuestionReply });

  const onQuestionInteraction = useCallback((sessionId: string, requestId: number) => {
    const session = input.sessionsRef.current.find((s) => s.id === sessionId);
    if (session && !session.worktreeRemoved) {
      keepHarnessQuestionOpen(session.harness, sessionId, requestId);
    }
  }, []);

  const onOpenApprovalSession = useCallback(
    (sessionId: string) => openApprovalOwnerSession(input, sessionId),
    [input.focusOpenSession, input.onSelectHistorySession],
  );

  return {
    onStop,
    onApproval,
    onQuestionReply,
    onQuestionInteraction,
    onOpenApprovalSession,
  };
}
