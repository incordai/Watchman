// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  useMemo,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { Session } from "../../features/sessions/model/session";
import { sessionChildHarnesses } from "../../features/sessions/model/handoff";
import type { MemoryPriming } from "../../features/sessions/model/memoryPriming";
import { mergeModelSettings, resolveModel } from "../../features/sessions/model/models";
import { createProxyReviewer } from "../../features/sessions/model/proxyReviewer";
import { usesProxyReview } from "../../features/memory/model/proxyReview";
import { announceApprovalHandedBack } from "../../features/notifications/model/notifications";
import { readApprovalAloud } from "../../features/voice/model/readAloud";
import { isVoiceModeOpen, voiceModeSessionId } from "../../features/voice/model/notificationSpeech";
import { observeTurnEvent, offerApproval } from "../../features/voice/model/turnSpeech";
import { setUnspokenReporter, showUnspokenNotice } from "../../features/voice/model/unspokenReplies";
import { syncDockBadge } from "../../features/notifications/model/dockBadge";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import { leafIds, type WorkspaceTab } from "../../features/workspace/model/layout";
import {
  cancelHarnessTurn,
  isLiveHarness,
  probeHarnessAvailability,
  refreshHarnessCatalogs,
  respondHarnessApproval,
  startHarnessBridge,
  type HarnessEvent,
} from "../../integrations/harness";
import {
  cancelScheduledFlush,
  deliversImmediately,
  scheduleHarnessFlush,
  type ScheduledFlush,
} from "../model/harnessFlush";
import { finishSessionScratch } from "../../integrations/harness/core/sessionScratch";
import { applyHarnessBatches } from "../model/sessionState";
import {
  bindResumedSessions,
  isAppQuitting,
  persistQuitState,
  reapWindowRuntime,
  type ResumedWorkspace,
} from "../model/appLifecycle";
import { reapWindow, setWindowReap } from "../model/windowReap";
import { withInstalledHarness } from "../workspaceSessionModel";
import { sameSettings } from "../workspaceTabModel";

/*
 * THE AGENTS' EVENTS COMING IN (`App.tsx` Workspace): every harness event is
 * queued per session and applied in batches (`harnessFlush.ts`: a visible
 * stream flushes on the next frame, a background one on a timer), except an
 * approval, which is applied at once and handed to the Incord proxy reviewer
 * (`proxyReviewer.ts`) or read aloud for the owner. Also stopping a session
 * before it is removed, the harness bridge with the window's reap on unload
 * (`windowReap.ts`, kept past unmount so the error screen can still reap),
 * and, once, the installed harnesses and their model catalogs.
 *
 * `getActiveSessionId` is a getter, not the ref: App declares the active
 * session's ref further down than this hook's call, and the getter reads it
 * only when an approval arrives, as the code did before it moved here.
 */

type QuitState = Parameters<typeof persistQuitState>;

export type HarnessPipelineInput = {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  harnessQueued: MutableRefObject<Map<string, HarnessEvent[]>>;
  harnessFlush: MutableRefObject<ScheduledFlush | null>;
  turnGen: MutableRefObject<Map<string, number>>;
  memoryPrimed: MutableRefObject<MemoryPriming>;
  toolsPrimed: MutableRefObject<MemoryPriming>;
  getActiveSessionId: () => string | undefined;
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  activeTabIdRef: MutableRefObject<string>;
  foregroundSurfaceRef: {
    readonly current: { workspaceVisible: boolean; inboxSessionId?: string };
  };
  projectCwdRef: MutableRefObject<string>;
  projectTerminalsRef: { readonly current: NonNullable<QuitState[6]> };
  lastDockSideRef: { readonly current: NonNullable<QuitState[7]> | null };
  readProjectReturnMemory: () => QuitState[4];
  resumed: ResumedWorkspace | null;
};

function isSessionInForeground(
  sessionId: string,
  tabsRef: HarnessPipelineInput["tabsRef"],
  activeTabIdRef: HarnessPipelineInput["activeTabIdRef"],
  foregroundSurfaceRef: HarnessPipelineInput["foregroundSurfaceRef"],
): boolean {
  if (document.hidden) return false;
  // Inbox owns its session surfaces outside the workspace tab tree.
  if (foregroundSurfaceRef.current.inboxSessionId === sessionId) return true;
  if (!foregroundSurfaceRef.current.workspaceVisible) return false;
  const tab = tabsRef.current.find((entry) => entry.id === activeTabIdRef.current);
  if (!tab) return false;
  if (leafIds(tab.layout).includes(sessionId)) return true;
  return tab.editorPanes.some((pane) =>
    pane.files.some(
      (file) => file.id === pane.activeFileId && file.agent?.sessionId === sessionId,
    ),
  );
}

function handleImmediateApprovalEvent(
  sessionId: string,
  event: HarnessEvent,
  sessionsRef: MutableRefObject<Session[]>,
  getActiveSessionId: () => string | undefined,
  proxyReviewer: ReturnType<typeof createProxyReviewer>,
): void {
  if (event.type === "approval.requested") {
    proxyReviewer.onRequested(sessionId, event);
    const asking = sessionsRef.current.find((s) => s.id === sessionId);
    const activeId = getActiveSessionId();
    const inVoiceMode =
      isVoiceModeOpen() &&
      (voiceModeSessionId() === sessionId || sessionId === activeId);
    if (
      asking &&
      (sessionId === activeId || inVoiceMode) &&
      !usesProxyReview(asking.harness, asking.runtimeMode)
    ) {
      if (inVoiceMode) offerApproval(sessionId, event.requestId);
      void readApprovalAloud(asking.harness, event, false, inVoiceMode).catch(() => undefined);
    }
  }
  if (event.type === "approval.resolved") {
    proxyReviewer.onResolved(sessionId, event);
  }
}

function buildHarnessProxyReviewer(
  sessionsRef: MutableRefObject<Session[]>,
  getActiveSessionId: () => string | undefined,
) {
  return createProxyReviewer({
    getSession: (sessionId) =>
      sessionsRef.current.find((s) => s.id === sessionId && !s.worktreeRemoved) ?? null,
    respond: (sessionId, requestId, decision) => {
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      if (!session || session.worktreeRemoved) return;
      respondHarnessApproval(session.harness, sessionId, requestId, decision, "proxy");
    },
    onOwnerDecides: (sessionId, event) => {
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      if (!session) return;
      const inVoiceMode = isVoiceModeOpen();
      if (inVoiceMode) offerApproval(sessionId, event.requestId);
      void announceApprovalHandedBack(session, event.requestId, sessionId === getActiveSessionId());
      void readApprovalAloud(session.harness, event, true, inVoiceMode).catch(() => undefined);
    },
  });
}

function useUnspokenReplyReporter(
  sessionsRef: MutableRefObject<Session[]>,
  setSessions: Dispatch<SetStateAction<Session[]>>,
): void {
  useEffect(() => {
    setUnspokenReporter((note) => {
      const session = note.sessionId
        ? sessionsRef.current.find((s) => s.id === note.sessionId)
        : undefined;
      if (!session || session.busy) {
        showUnspokenNotice(note);
        return;
      }
      setSessions((prev) =>
        prev.map((s) =>
          s.id === session.id
            ? {
                ...s,
                blocks: [
                  ...s.blocks,
                  { id: crypto.randomUUID(), role: "system", text: note.text, notice: "error" },
                ],
              }
            : s,
        ),
      );
    });
    return () => setUnspokenReporter(null);
  }, [sessionsRef, setSessions]);
}

function useWindowReapBridge(input: HarnessPipelineInput): void {
  const {
    sessionsRef,
    tabsRef,
    activeTabIdRef,
    projectCwdRef,
    projectTerminalsRef,
    lastDockSideRef,
    readProjectReturnMemory,
    harnessFlush,
    resumed,
  } = input;
  useEffect(() => {
    if (resumed?.sessions.length) bindResumedSessions(resumed.sessions);
    const stopBridge = startHarnessBridge();
    const runReap = async () => {
      if (isAppQuitting()) return;
      await persistQuitState(
        sessionsRef.current,
        tabsRef.current,
        activeTabIdRef.current,
        projectCwdRef.current,
        readProjectReturnMemory(),
        "unload",
        projectTerminalsRef.current,
        lastDockSideRef.current ?? undefined,
      ).finally(() =>
        reapWindowRuntime(sessionsRef.current, tabsRef.current, projectTerminalsRef.current),
      );
    };
    // Kept after this unmounts, so the error screen can still reap the window.
    setWindowReap(runReap);
    const reap = () => void reapWindow();
    window.addEventListener("pagehide", reap);
    window.addEventListener("beforeunload", reap);
    return () => {
      window.removeEventListener("pagehide", reap);
      window.removeEventListener("beforeunload", reap);
      stopBridge();
      cancelScheduledFlush(harnessFlush.current);
      harnessFlush.current = null;
    };
  }, [resumed, readProjectReturnMemory]);
}

function reconcileCatalogSession(session: Session): Session {
  if (!isLiveHarness(session.harness)) return session;
  const resolved = resolveModel(session.harness, session.model);
  const modelSettings = mergeModelSettings(resolved, session.modelSettings);
  if (resolved.id === session.model && sameSettings(modelSettings, session.modelSettings)) {
    return session;
  }
  return { ...session, model: resolved.id, modelSettings };
}

function useInitialHarnessProbe(
  sessionsRef: MutableRefObject<Session[]>,
  setSessions: Dispatch<SetStateAction<Session[]>>,
): void {
  useEffect(() => {
    void probeHarnessAvailability().then(() => {
      setSessions((prev) => {
        const next = prev.map(withInstalledHarness);
        return next.some((session, index) => session !== prev[index]) ? next : prev;
      });
    });
    // Only the harnesses already in this window. Probing every installed CLI
    // at boot left unused agents (especially Pi) running in the background.
    const harnesses = [...new Set(sessionsRef.current.map((session) => session.harness))];
    void refreshHarnessCatalogs(harnesses).then(() => {
      setSessions((prev) => prev.map(reconcileCatalogSession));
    });
  }, []);
}

async function stopSessionBeforeRemoval(
  sessionId: string,
  sessionsRef: MutableRefObject<Session[]>,
  turnGen: MutableRefObject<Map<string, number>>,
  flushHarnessEvents: () => void,
): Promise<Session | undefined> {
  await orchestrator.stopForSession(sessionId);
  const open = sessionsRef.current.find((session) => session.id === sessionId);
  if (!open?.busy) {
    void finishSessionScratch(open?.providerSessionId);
    return open;
  }
  turnGen.current.set(sessionId, (turnGen.current.get(sessionId) ?? 0) + 1);
  flushHarnessEvents();
  await Promise.all(
    sessionChildHarnesses(open).map((harness) =>
      cancelHarnessTurn(harness, sessionId).catch(() => undefined),
    ),
  );
  flushHarnessEvents();
  void finishSessionScratch(open.providerSessionId);
  return sessionsRef.current.find((session) => session.id === sessionId);
}

export function useHarnessPipeline(input: HarnessPipelineInput) {
  const { sessionsRef, setSessions, harnessQueued, harnessFlush, turnGen, getActiveSessionId } = input;

  const flushHarnessEvents = useCallback(() => {
    cancelScheduledFlush(harnessFlush.current);
    harnessFlush.current = null;
    const batches = harnessQueued.current;
    if (batches.size === 0) return;
    harnessQueued.current = new Map();
    const next = applyHarnessBatches(sessionsRef, setSessions, batches);
    if (next) syncDockBadge(next);
  }, []);

  const stopSessionForRemoval = useCallback(
    (sessionId: string) =>
      stopSessionBeforeRemoval(sessionId, sessionsRef, turnGen, flushHarnessEvents),
    [flushHarnessEvents],
  );

  const applyApprovalEvent = useCallback((sessionId: string, event: HarnessEvent) => {
    const queued = harnessQueued.current.get(sessionId) ?? [];
    harnessQueued.current.delete(sessionId);
    const next = applyHarnessBatches(
      sessionsRef,
      setSessions,
      new Map([[sessionId, [...queued, event]]]),
    );
    if (next) syncDockBadge(next);
  }, []);

  const proxyReviewer = useMemo(
    () => buildHarnessProxyReviewer(sessionsRef, getActiveSessionId),
    [],
  );

  const enqueueHarnessEvent = useCallback(
    (sessionId: string, event: HarnessEvent) => {
      input.memoryPrimed.current.observe(sessionId, event);
      input.toolsPrimed.current.observe(sessionId, event);
      const sess = sessionsRef.current.find((s) => s.id === sessionId);
      const workerMeta = sess?.orchestrationLeadId
        ? {
            leadId: sess.orchestrationLeadId,
            label: sess.title?.trim() || "Worker",
            context: { harness: sess.harness, cwd: sess.cwd },
          }
        : undefined;
      observeTurnEvent(sessionId, event, workerMeta);
      if (deliversImmediately(event)) {
        applyApprovalEvent(sessionId, event);
        handleImmediateApprovalEvent(sessionId, event, sessionsRef, getActiveSessionId, proxyReviewer);
        return;
      }
      const events = harnessQueued.current.get(sessionId);
      if (events) events.push(event);
      else harnessQueued.current.set(sessionId, [event]);
      const foreground = isSessionInForeground(
        sessionId,
        input.tabsRef,
        input.activeTabIdRef,
        input.foregroundSurfaceRef,
      );
      if (foreground && harnessFlush.current?.kind === "timeout") {
        cancelScheduledFlush(harnessFlush.current);
        harnessFlush.current = null;
      }
      if (!harnessFlush.current) {
        harnessFlush.current = scheduleHarnessFlush(flushHarnessEvents, foreground);
      }
    },
    [applyApprovalEvent, flushHarnessEvents, proxyReviewer],
  );

  useUnspokenReplyReporter(sessionsRef, setSessions);
  useWindowReapBridge(input);
  useInitialHarnessProbe(sessionsRef, setSessions);

  return { flushHarnessEvents, stopSessionForRemoval, enqueueHarnessEvent };
}
