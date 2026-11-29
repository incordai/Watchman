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

export function useTurnControls(input: TurnControlsInput) {
  const {
    sessions,
    sessionsRef,
    setSessions,
    turnGen,
    flushHarnessEvents,
    tabsRef,
    activeTabIdRef,
    projectTerminalFocusedRef,
    setInspectedWorkerId,
    focusOpenSession,
    onSelectHistorySession,
    onSubmit,
  } = input;

  const onStop = useCallback(
    (sessionId: string, managed = false) => {
      if (!managed) {
        // The owner stopped: the project's roadmap holds until they speak again (`roadmapFlow.ts`). Every
        // way to stop this chat comes here (the button, "Stop all", Escape); a worker stopped alone does not.
        // The heartbeat leaves it alone too until the owner writes to it again (`heartbeat.ts`).
        noteOwnerStop(sessionId);
        const owned = sessionsRef.current.find((entry) => entry.id === sessionId);
        if (owned && !owned.inboxAsk && !owned.orchestrationLeadId) void roadmapStop(sessionWorkCwd(owned));
        const stopping = orchestrator.stopForSession(sessionId);
        if (stopping) {
          void stopping.catch(console.error);
          return;
        }
      }
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      turnGen.current.set(sessionId, (turnGen.current.get(sessionId) ?? 0) + 1);
      cancelTurnSpeech(sessionId);
      flushHarnessEvents();
      if (session) {
        for (const id of sessionChildHarnesses(session)) {
          void cancelHarnessTurn(id, sessionId);
        }
      }
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== sessionId) return s;
          // A card answered by message closes with the owner's Stop; nothing is sent.
          const stopped = closeMessageCard(stopStreaming(s), "cancelled");
          // Stopped while the outgoing agent wrote its handoff: the next turn
          // reads whatever memory holds (`memoryHandoff.ts`).
          const completed = isPreparingHandoff(stopped)
            ? completeHandoff(stopped)
            : stopped;
          const ready = { ...completed, worktreePreparing: undefined };
          if (ready.queuedMessages?.length) {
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
          return ready;
        }),
      );
      if (session) {
        notifyReviewChanged(sessionId);
        nudgeWorkspace(sessionWorkCwd(session));
        notifyGitChanged();
        nudgeWatchedFiles();
        window.setTimeout(() => nudgeWatchedFiles(), 150);
      } else {
        notifyReviewChanged(sessionId);
      }
    },
    [flushHarnessEvents],
  );

  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const inTerminal = Boolean(target?.closest(".watchman-terminal"));
      const activeTabId = activeTabIdRef.current;
      const sessionId = focusedBusyAgentSessionId(
        activeTabId,
        tabsRef.current,
        sessionsRef.current,
        projectTerminalFocusedRef.current,
      );
      if (
        !sessionId ||
        !shouldStopFocusedTurnOnEscape(event, {
          inTerminal,
          focusedSessionBusy: true,
        })
      ) {
        return;
      }

      // Other surfaces (drag/reorder included) can claim Escape later in the
      // same keydown dispatch. Defer the destructive stop until every handler
      // has had a chance to preventDefault, then verify focus did not move.
      deferUnhandledEscape(event, () => {
        const stillFocusedSessionId = focusedBusyAgentSessionId(
          activeTabIdRef.current,
          tabsRef.current,
          sessionsRef.current,
          projectTerminalFocusedRef.current,
        );
        if (
          activeTabIdRef.current !== activeTabId ||
          stillFocusedSessionId !== sessionId
        ) {
          return;
        }
        onStop(sessionId);
      });
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [onStop]);

  // Answered by the page that holds the turn: this one, or, for a turn a web
  // client only watches the desktop run, the desktop window, which takes the
  // answer back in here (`app/mobile/desktopApprovals.ts`).
  const onApproval = useCallback(
    (sessionId: string, requestId: number, decision: ApprovalDecision) => {
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      if (!session || session.worktreeRemoved) return;
      if (holdsTurn(session, isWebClient())) {
        // The owner at the prompt. If the turn already exited or Watchman restarted,
        // settle the orphaned approval block so the card does not stay stuck on screen.
        const handled = respondHarnessApproval(
          session.harness,
          sessionId,
          requestId,
          decision,
          "owner",
        );
        if (!handled) {
          setSessions((prev) =>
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
    },
    [],
  );
  useDesktopApprovalAnswers(!isWebClient(), ({ sessionId, requestId, decision }) =>
    onApproval(sessionId, requestId, decision),
  );
  // A spoken "approve" or "deny" in voice mode goes the same way as the card's buttons.
  useEffect(() => {
    setApprovalResponder(onApproval);
    return () => setApprovalResponder(null);
  }, [onApproval]);

  const onQuestionReply = useCallback(
    (sessionId: string, requestId: number, reply: UserQuestionReply) => {
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      if (!session || session.worktreeRemoved) return;
      // A card whose turn has ended (Codex's async questions) is answered by the
      // owner's next message, through the one send path; any other by the harness.
      replyToQuestion(session, requestId, reply, {
        setSessions,
        send: (text) =>
          onSubmit(sessionId, text, [], {
            origin: "owner",
            ...(session.orchestrationLeadId ? { managed: true } : {}),
          }),
        // The owner chose the option.
        respond: () =>
          respondHarnessQuestion(session.harness, sessionId, requestId, reply, "owner"),
      });
    },
    [onSubmit],
  );

  // Minimized, the window goes to the floating bar, keeps it told how the
  // sessions stand, and takes the approvals and answers given on it.
  useMinimizeToBar(sessions, { onApproval, onQuestionReply });

  const onQuestionInteraction = useCallback(
    (sessionId: string, requestId: number) => {
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      if (session && !session.worktreeRemoved)
        keepHarnessQuestionOpen(session.harness, sessionId, requestId);
    },
    [],
  );

  const onOpenApprovalSession = useCallback(
    (sessionId: string) => {
      const parentId =
        sessionsRef.current.find((session) => session.id === sessionId)
          ?.orchestrationLeadId ?? orchestrator.forSession(sessionId)?.leadId;
      if (parentId && parentId !== sessionId) {
        setInspectedWorkerId(sessionId);
        if (!focusOpenSession(parentId)) void onSelectHistorySession(parentId);
      } else if (!focusOpenSession(sessionId)) {
        void onSelectHistorySession(sessionId);
      }
    },
    [focusOpenSession, onSelectHistorySession],
  );

  return {
    onStop,
    onApproval,
    onQuestionReply,
    onQuestionInteraction,
    onOpenApprovalSession,
  };
}
