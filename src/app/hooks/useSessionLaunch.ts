// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import { restartPrompt, restartsCold } from "../../features/sessions/model/cacheGuard";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import { loadCacheExpiryAction } from "../../features/settings/model/settings";
import { packetSessionId, readSessionMemory } from "../../features/sessions/model/sessionPacket";
import { reportError } from "../../features/notifications/model/errorNotices";
import { acknowledgeSend } from "../../features/voice/model/readAloud";
import { sessionAcknowledgement } from "../../features/voice/model/acknowledgements";
import type { Attachment, Session } from "../../features/sessions/model/session";
import { leafIds, splitPane, type WorkspaceTab } from "../../features/workspace/model/layout";
import { sameProjectPath } from "../../features/projects/model/recents";
import type { QuickLaunch } from "../../features/quick-composer/model/quickComposer";
import type { AppSessionPlacement } from "../../features/agent-app/model/agentApp";
import { acceptQuickLaunch } from "../model/quickLaunchSession";
import { useQuickComposerLaunches } from "../../features/quick-composer/hooks/useQuickComposerLaunches";
import { isWebClient } from "../../platform/web/mode";
import { createLateApprovalResumer } from "../model/lateApprovals";
import { claimDelivery, fetchDecidedCards } from "../../features/memory/model/ownerConsole";
import { createReplyAsks, raiseReplyAsk } from "../model/replyAsks";
import { loadQuestionPopups } from "../../features/settings/model/agentSettings";
import { appLog } from "../../shared/appLog";
import type { SidebarTabId } from "../../features/settings/model/appearance";
import type { SpaceSelection } from "../../features/spaces/model/spaces";
import type { Submit } from "../workspaceSubmit";
import type { SubmissionAcceptance } from "../model/submissionAcceptance";

/*
 * Starting work in the workspace (`App.tsx` Workspace): the owner's message
 * (`onSubmit`, with the cold-cache restart), a quick
 * launch from the quick composer or the agent app, and the engine's late
 * approvals and reply asks that resume an agent. Each reaches the session
 * through `submitSession`, App.tsx's one send path.
 */

/** How long the engine is asked again for approvals given after their agent stopped waiting. */
const LATE_APPROVAL_POLL_MS = 15_000;

type SetFlag = Dispatch<SetStateAction<boolean>>;
type QuickLaunchDeps = Parameters<typeof acceptQuickLaunch>[2];

export type SessionLaunchInput = {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  setTabs: Dispatch<SetStateAction<WorkspaceTab[]>>;
  setActiveTabId: (id: string) => void;
  setComposerFocused: SetFlag;
  setProjectCwd: QuickLaunchDeps["setProjectCwd"];
  setRecents: QuickLaunchDeps["setRecents"];
  /** Closes the pages over the workspace, when a launch reveals its session. */
  views: {
    setSearchViewOpen: SetFlag;
    setInboxViewOpen: SetFlag;
    setNotesViewOpen: SetFlag;
    setAutomationsViewOpen: SetFlag;
    setMemoryViewOpen: SetFlag;
    setNetworkViewOpen: SetFlag;
    setChatViewOpen: SetFlag;
    setDesignViewOpen?: SetFlag;
    setSpaceSelection: Dispatch<SetStateAction<SpaceSelection | null>>;
  };
  setSidebarTab: (tab: SidebarTabId, project?: string) => void;
  appendTab: (tab: WorkspaceTab, cwd?: string) => void;
  focusOpenSession: (sessionId: string) => void;
  ensureOpenSession: (sessionId: string) => Promise<Session | null>;
  submitSession: Submit;
  onSaveDraft: (sessionId: string, text: string, attachments?: Attachment[], appRequestId?: string) => SubmissionAcceptance;
  workspaceNavigation: { isSwitching: (sessionId: string) => boolean };
};

/** Show the sessions page: the other pages over the workspace close, and the sidebar shows Sessions. */
function revealSessions(views: SessionLaunchInput["views"], setSidebarTab: SessionLaunchInput["setSidebarTab"], cwd: string) {
  views.setSearchViewOpen(false);
  views.setInboxViewOpen(false);
  views.setNotesViewOpen(false);
  views.setAutomationsViewOpen(false);
  views.setMemoryViewOpen(false);
  views.setNetworkViewOpen(false);
  views.setChatViewOpen(false);
  views.setDesignViewOpen?.(false);
  views.setSpaceSelection(null);
  setSidebarTab("sessions", cwd);
}

/**
 * The owner's message. COMPACT, ELSE RESTART (`cacheGuard.ts` restartsCold):
 * the owner's message to a session whose cache went cold on a large context
 * starts a fresh session in the same place, carrying where it left off,
 * instead of re-reading the whole context at full price. Coming back to a
 * session later is the same case: its cache has gone cold by then. Where it
 * left off is THE SESSION'S MEMORY from the engine (`sessionPacket.ts`), never
 * its chat text (the owner, 2026-10-25). Once per session: a message sent to
 * the old session after its restart means the owner chose to stay, and goes
 * through.
 */
function useOwnerSubmit(
  input: SessionLaunchInput,
  launchQuickSessionRef: MutableRefObject<(launch: QuickLaunch, deliveryId: string) => unknown>,
) {
  const { submitSession, workspaceNavigation, sessionsRef } = input;
  const coldRestarted = useRef(new Set<string>());
  return useCallback(
    (...args: Parameters<Submit>): boolean => {
      // Reject before async preparation can make the composer clear its draft.
      if (workspaceNavigation.isSwitching(args[0])) return false;
      const target = sessionsRef.current.find((session) => session.id === args[0]);
      const cold =
        // "Off" in Settings › Agents means the guard does nothing, a fresh restart included.
        target && !target.busy && !coldRestarted.current.has(target.id) && loadCacheExpiryAction() !== "off"
          ? restartsCold(
              target,
              Date.now(),
              args[3],
              (id) => Boolean(orchestrator.activeRun(id) || orchestrator.pausedInCheckout(target.worktreeCwd ?? target.cwd)),
            )
          : null;
      if (target && cold) {
        coldRestarted.current.add(target.id);
        void readSessionMemory({ cwd: target.cwd, sessionId: packetSessionId(target) })
          .then((memory) => {
            if (memory.problem)
              console.warn("The cold restart could not read the session's memory:", memory.problem);
            return launchQuickSessionRef.current(
              {
                prompt: restartPrompt(target, args[1], cold, memory),
                cwd: target.cwd,
                harness: target.harness,
                model: target.model,
                modelSettings: target.modelSettings,
                runtimeMode: target.runtimeMode,
                attachments: args[2],
                // The same worktree, not a new one (`quickWorkspace.ts`).
                ...(target.worktreeCwd ? { worktreeCwd: target.worktreeCwd } : {}),
                reveal: true,
                // The first send of this message: the old session never got it. It is the
                // owner's when the owner sent it, with the memory packet around it
                // Watchman's; anything else that reached here (a continue) is Watchman's.
                origin: args[3]?.origin ?? "automated:unmarked",
                ownerWords: args[1],
              },
              crypto.randomUUID(),
            );
          })
          .catch((error: unknown) =>
            reportError(
              "cold-restart",
              "Couldn't start a fresh session",
              {
                say: "Your message was not sent. Send it again to continue in this session.",
                details: error instanceof Error ? error.message : String(error),
              },
            ),
          );
        acknowledgeSend(sessionAcknowledgement(args[3]));
        return true;
      }
      const result = submitSession(...args);
      // Hands-free says it heard, by name, while the agent works.
      if (result !== false) acknowledgeSend(sessionAcknowledgement(args[3]));
      if (typeof result === "boolean") return result;
      // Deferred errors have already been displayed by submitAfterProjectSync.
      void result.catch(() => undefined);
      return true;
    },
    [submitSession],
  );
}

/** A quick launch (quick composer, agent app, cold restart): a session made, placed, revealed and sent. */
function useLaunchQuickSession(input: SessionLaunchInput) {
  const { appendTab, submitSession, onSaveDraft, sessionsRef, setSessions, tabsRef, setTabs } = input;
  const latest = useRef(input);
  latest.current = input;
  return useCallback(
    (
      launch: QuickLaunch,
      deliveryId: string,
      placement?: AppSessionPlacement,
      openTab?: boolean,
    ) =>
      acceptQuickLaunch(launch, deliveryId, {
        getSessions: () => sessionsRef.current,
        updateSessions: (update) => {
          sessionsRef.current = update(sessionsRef.current);
          // Compose with submission's queued transcript updates.
          setSessions(update);
        },
        appendTab,
        placeSession: (sessionId, target, cwd) => {
          const anchor = sessionsRef.current.find(
            (session) => session.id === target.besideSessionId,
          );
          const tab = tabsRef.current.find((entry) =>
            leafIds(entry.layout).includes(target.besideSessionId),
          );
          if (!anchor || !sameProjectPath(anchor.cwd, cwd) || !tab)
            throw new Error("The target session must be open in this project");
          const nextTabs = tabsRef.current.map((entry) =>
            entry.id === tab.id
              ? {
                  ...entry,
                  layout: splitPane(
                    entry.layout,
                    target.besideSessionId,
                    target.direction,
                    sessionId,
                  ),
                  focusedId: launch.reveal ? sessionId : entry.focusedId,
                  diffFocused: launch.reveal ? false : entry.diffFocused,
                }
              : entry,
          );
          tabsRef.current = nextTabs;
          setTabs(nextTabs);
          return tab.id;
        },
        setProjectCwd: latest.current.setProjectCwd,
        setRecents: latest.current.setRecents,
        revealTab: (id, cwd) => {
          const { views, setSidebarTab, setActiveTabId, setComposerFocused } = latest.current;
          setActiveTabId(id);
          setComposerFocused(false);
          revealSessions(views, setSidebarTab, cwd);
        },
        submit: submitSession,
        saveDraft: (id, prompt, attachments, requestId) =>
          flushSync(() =>
            onSaveDraft(id, prompt, attachments, requestId),
          ),
      }, placement, openTab),
    [appendTab, submitSession, onSaveDraft],
  );
}

/**
 * The engine's answers that resume an agent, on the desktop that runs them.
 * A guarded action the owner approved after its agent stopped waiting: the
 * agent is told to go ahead once its turn is over (`model/lateApprovals.ts`).
 * Only sessions open in THIS window are resumed, so a window never drives a
 * session another window runs; the engine's single claim settles the rest.
 * And a question an agent ends its reply with becomes a decision card the
 * proxy or the owner answers, from any device; the answer is the agent's next
 * message (`model/replyAsks.ts`).
 */
function useEngineResumes(
  sessionsRef: MutableRefObject<Session[]>,
  submitSessionRef: MutableRefObject<Submit>,
  ensureOpenSessionRef: MutableRefObject<(sessionId: string) => Promise<Session | null>>,
) {
  useEffect(() => {
    if (isWebClient()) return;
    const resume = createLateApprovalResumer({
      fetchDecided: fetchDecidedCards,
      findSession: async (card) =>
        sessionsRef.current.find(
          (session) => session.providerSessionId === card.sessionId,
        )?.id ?? null,
      openSession: (id) => ensureOpenSessionRef.current(id),
      claim: claimDelivery,
      // Watchman's go-ahead after an approval: marked by who approved (the owner, the proxy,
      // or Watchman's relay when the card does not say).
      submit: (id, prompt, requestId, mark) =>
        submitSessionRef.current(id, prompt, [], {
          appRequestId: requestId,
          ...mark,
        }),
      report: (problem) =>
        reportError("late-approval", "Couldn't resume the agent", {
          say: "Your approval was received late and the agent did not restart. Send it a message to continue.",
          details: problem,
        }),
      nowSecs: () => Math.floor(Date.now() / 1000),
    });
    const timer = window.setInterval(() => {
      // An unreachable engine is tried again on the next tick.
      resume().catch(() => undefined);
    }, LATE_APPROVAL_POLL_MS);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (isWebClient()) return;
    const pass = createReplyAsks({
      raise: raiseReplyAsk,
      fetchDecided: fetchDecidedCards,
      sessions: () => sessionsRef.current,
      submit: (id, prompt, requestId, mark) =>
        submitSessionRef.current(id, prompt, [], {
          appRequestId: requestId,
          ...mark,
        }),
      log: appLog,
      popups: loadQuestionPopups,
    });
    const timer = window.setInterval(() => {
      pass().catch(() => undefined);
    }, LATE_APPROVAL_POLL_MS);
    return () => window.clearInterval(timer);
  }, []);
}

/** Keep a ref on the latest value, for callbacks made once that must call the current one. */
function useLatest<T>(value: T): MutableRefObject<T> {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

/**
 * Starting work: the owner's message, quick launches, and
 * the engine's resumes. Returns what the rest of the workspace calls, and the
 * refs its once-made callbacks read.
 */
export function useSessionLaunch(input: SessionLaunchInput) {
  const launchQuickSession = useLaunchQuickSession(input);
  useQuickComposerLaunches(launchQuickSession);
  const launchQuickSessionRef = useLatest(launchQuickSession);
  const submitSessionRef = useLatest(input.submitSession);
  const saveDraftRef = useLatest(input.onSaveDraft);
  const ensureOpenSessionRef = useLatest(input.ensureOpenSession);
  const onSubmit = useOwnerSubmit(input, launchQuickSessionRef);
  useEngineResumes(input.sessionsRef, submitSessionRef, ensureOpenSessionRef);
  return { onSubmit, launchQuickSessionRef, submitSessionRef, saveDraftRef, ensureOpenSessionRef };
}
