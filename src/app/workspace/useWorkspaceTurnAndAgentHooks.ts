// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useRef } from "react";
import { useCacheGuard } from "../hooks/useCacheGuard";
import { useIdleWatch } from "../hooks/useIdleWatch";
import { useHeartbeat } from "../hooks/useHeartbeat";
import { useSessionLaunch } from "../hooks/useSessionLaunch";
import { useSubmitSession } from "../hooks/useSubmitSession";
import { useOrchestrationHost } from "../hooks/useOrchestrationHost";
import { useProjectSiteHost } from "../hooks/useProjectSiteHost";
import { useBtwThreads } from "../hooks/useBtwThreads";
import { useHandoffAndCompact } from "../hooks/useHandoffAndCompact";
import { useUsageLimitResume } from "../hooks/useUsageLimitResume";
import { useCliFallback } from "../hooks/useCliFallback";
import { useOpenBeside } from "../hooks/useOpenBeside";
import { useModelAndDrafts } from "../hooks/useModelAndDrafts";
import { useQueuedTurns } from "../hooks/useQueuedTurns";
import { useBackgroundTick } from "../hooks/useBackgroundTick";
import { usePlanActions } from "../hooks/usePlanActions";
import { useTurnControls } from "../hooks/useTurnControls";
import type { WorkspaceCoreState } from "./useWorkspaceCoreState";
import type { WorkspacePinAndNav } from "./useWorkspacePinAndNav";
import type { WorkspaceActiveAndStatus } from "./useWorkspaceActiveAndStatus";
import type { WorkspaceBridgeAndPersistence } from "./useWorkspaceBridgeAndPersistence";
import type { WorkspaceTabAndSessionHooks } from "./useWorkspaceTabAndSessionHooks";

function useSubmitAndLaunchHooks(opts: {
  core: WorkspaceCoreState;
  nav: WorkspacePinAndNav;
  derived: WorkspaceActiveAndStatus;
  tabAndSession: WorkspaceTabAndSessionHooks;
  onSaveDraft: ReturnType<typeof useModelAndDrafts>["onSaveDraft"];
}) {
  const { core, nav, derived, tabAndSession, onSaveDraft } = opts;
  const submitSession = useSubmitSession({
    sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    activeSessionIdRef: core.activeSessionIdRef, agentResumes: core.agentResumes,
    deadAgentResume: core.deadAgentResume, turnGen: core.turnGen,
    memoryPrimed: core.memoryPrimed, toolsPrimed: core.toolsPrimed,
    handoffWrites: core.handoffWrites, editedResends: core.editedResends,
    projectLocationSyncs: core.projectLocationSyncs, removingSessionIds: core.removingSessionIds,
    removingWorktreePaths: core.removingWorktreePaths, switchingWorktrees: core.switchingWorktrees,
    workspacePins: nav.workspacePins, submitAfterProjectSyncRef: core.submitAfterProjectSyncRef,
    workspaceNavigation: nav.workspaceNavigation, enqueueHarnessEvent: derived.enqueueHarnessEvent,
    flushHarnessEvents: derived.flushHarnessEvents,
    dismissNoticesForContinuedSession: tabAndSession.dismissNoticesForContinuedSession,
    applyProjectLocationChange: tabAndSession.applyProjectLocationChange,
  });
  core.submitAfterProjectSyncRef.current = submitSession;

  const launch = useSessionLaunch({
    sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    tabsRef: core.tabsRef, setTabs: core.setTabs,
    setActiveTabId: nav.setActiveTabId, setComposerFocused: core.setComposerFocused,
    setProjectCwd: core.setProjectCwd, setRecents: core.setRecents,
    views: {
      setSearchViewOpen: core.setSearchViewOpen, setInboxViewOpen: core.setInboxViewOpen,
      setNotesViewOpen: core.setNotesViewOpen, setAutomationsViewOpen: core.setAutomationsViewOpen,
      setMemoryViewOpen: core.setMemoryViewOpen, setNetworkViewOpen: core.setNetworkViewOpen,
      setChatViewOpen: core.setChatViewOpen, setDesignViewOpen: core.setDesignViewOpen,
      setSpaceSelection: core.setSpaceSelection,
    },
    setSidebarTab: derived.setSidebarTab, appendTab: nav.appendTab,
    focusOpenSession: tabAndSession.focusOpenSession, ensureOpenSession: tabAndSession.ensureOpenSession,
    submitSession, onSaveDraft, workspaceNavigation: nav.workspaceNavigation,
  });

  return { submitSession, ...launch };
}

function useWatchersQueueAndFallbackHooks(
  core: WorkspaceCoreState,
  derived: WorkspaceActiveAndStatus,
  onSubmit: ReturnType<typeof useSessionLaunch>["onSubmit"],
) {
  useBackgroundTick();
  const planActions = usePlanActions({
    sessionsRef: core.sessionsRef, setSessions: core.setSessions, onSubmit,
  });
  const queuedTurns = useQueuedTurns({
    sessions: core.sessions, sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    queueDispatchingRef: core.queueDispatchingRef,
    enqueueHarnessEvent: derived.enqueueHarnessEvent, flushHarnessEvents: derived.flushHarnessEvents,
    onSubmit,
  });
  useIdleWatch({
    sessionsRef: core.sessionsRef, deadAgentResume: core.deadAgentResume,
    agentResumes: core.agentResumes, enqueueHarnessEvent: derived.enqueueHarnessEvent,
    flushHarnessEvents: derived.flushHarnessEvents, onSubmit,
  });
  useHeartbeat({ sessionsRef: core.sessionsRef, onSubmit });

  const onUsageLimitAccountChange = useUsageLimitResume({
    sessions: core.sessions, sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    onUsageLimitResume: queuedTurns.onUsageLimitResume,
    usageResumingRef: core.usageResumingRef, usageResetLookups: core.usageResetLookups,
  });
  core.usageLimitAccountChangeRef.current = onUsageLimitAccountChange;

  useCliFallback({
    sessions: core.sessions, sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    enqueueHarnessEvent: derived.enqueueHarnessEvent, flushHarnessEvents: derived.flushHarnessEvents,
    onSubmit,
  });

  return { ...planActions, ...queuedTurns, onUsageLimitAccountChange };
}

function useBesideHandoffAndControls(opts: {
  core: WorkspaceCoreState;
  nav: WorkspacePinAndNav;
  derived: WorkspaceActiveAndStatus;
  bridge: WorkspaceBridgeAndPersistence;
  tabAndSession: WorkspaceTabAndSessionHooks;
  onSubmit: ReturnType<typeof useSessionLaunch>["onSubmit"];
}) {
  const { core, nav, derived, bridge, tabAndSession, onSubmit } = opts;
  const openBeside = useOpenBeside({
    sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    tabsRef: core.tabsRef, setTabs: core.setTabs,
    activeTabIdRef: core.activeTabIdRef, setActiveTabId: nav.setActiveTabId,
    appendTab: nav.appendTab, setProjectTerminalFocused: core.setProjectTerminalFocused,
    setComposerFocused: core.setComposerFocused, onSubmit,
  });
  const btwThreads = useBtwThreads({
    sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    persistSession: bridge.persistSession, btwRequestsRef: core.btwRequestsRef,
  });
  const handoffAndCompact = useHandoffAndCompact({
    sessions: core.sessions, sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    turnGen: core.turnGen, handoffWrites: core.handoffWrites,
    enqueueHarnessEvent: derived.enqueueHarnessEvent, flushHarnessEvents: derived.flushHarnessEvents,
    openSessionBeside: openBeside.openSessionBeside, onSubmit,
  });
  core.compactRef.current = handoffAndCompact.onCompactContext;

  core.handoffAndClearRef.current = useCacheGuard({
    sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    turnGen: core.turnGen, memoryPrimed: core.memoryPrimed, toolsPrimed: core.toolsPrimed,
    enqueueHarnessEvent: derived.enqueueHarnessEvent, flushHarnessEvents: derived.flushHarnessEvents,
    onCompactContext: handoffAndCompact.onCompactContext,
  });
  const turnControls = useTurnControls({
    sessions: core.sessions, sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    turnGen: core.turnGen, flushHarnessEvents: derived.flushHarnessEvents,
    tabsRef: core.tabsRef, activeTabIdRef: core.activeTabIdRef,
    projectTerminalFocusedRef: core.projectTerminalFocusedRef,
    setInspectedWorkerId: core.setInspectedWorkerId,
    focusOpenSession: tabAndSession.focusOpenSession,
    onSelectHistorySession: tabAndSession.onSelectHistorySession,
    onSubmit,
  });

  return { ...openBeside, ...btwThreads, ...handoffAndCompact, ...turnControls };
}

function useOrchestrationAndLiveAgentHooks(opts: {
  core: WorkspaceCoreState;
  nav: WorkspacePinAndNav;
  derived: WorkspaceActiveAndStatus;
  tabAndSession: WorkspaceTabAndSessionHooks;
  submitAndLaunch: ReturnType<typeof useSubmitAndLaunchHooks>;
  onOpenApprovalSession: (sessionId: string) => void;
  onStop: (sessionId: string) => void;
}) {
  const { core, nav, derived, tabAndSession, submitAndLaunch, onOpenApprovalSession, onStop } = opts;

  const onCwdChangeRef = useRef(tabAndSession.onCwdChange);
  onCwdChangeRef.current = tabAndSession.onCwdChange;
  const onProjectCreated = useCallback((sessionId: string, path: string) => {
    onCwdChangeRef.current(sessionId, path);
    core.memoryPrimed.current.forget(sessionId);
    core.toolsPrimed.current.forget(sessionId);
  }, [core.memoryPrimed, core.toolsPrimed]);

  useProjectSiteHost({
    setProjectTerminals: core.setProjectTerminals,
    lastDockSideRef: core.lastDockSideRef,
  });

  const orchestration = useOrchestrationHost({
    sessions: core.sessions, sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    tabs: core.tabs, tabsRef: core.tabsRef, setTabs: core.setTabs,
    activeTabId: core.activeTabId, setActiveTabId: nav.setActiveTabId,
    setComposerFocused: core.setComposerFocused, setHistory: core.setHistory,
    setStoredLinkedSessions: core.setStoredLinkedSessions, projectCwdRef: core.projectCwdRef,
    projectTerminalsRef: core.projectTerminalsRef, setProjectTerminals: core.setProjectTerminals,
    lastDockSideRef: core.lastDockSideRef, orchestrationRuns: core.orchestrationRuns,
    inspectedWorkerId: core.inspectedWorkerId, setInspectedWorkerId: core.setInspectedWorkerId,
    workerDetailRequest: core.workerDetailRequest, setWorkerDetailRequest: core.setWorkerDetailRequest,
    adminAskPending: core.adminAskPending, setAdminAsk: core.setAdminAsk,
    newProjectAskPending: core.newProjectAskPending, setNewProjectAsk: core.setNewProjectAsk,
    onProjectCreated, appReceipts: core.appReceipts,
    enqueueHarnessEvent: derived.enqueueHarnessEvent, flushHarnessEvents: derived.flushHarnessEvents,
    checkOpenWorktreeFiles: tabAndSession.checkOpenWorktreeFiles,
    focusOpenSession: tabAndSession.focusOpenSession, ensureOpenSession: tabAndSession.ensureOpenSession,
    onSelectHistorySession: tabAndSession.onSelectHistorySession,
    onOpenApprovalSession, onStop,
    submitSession: submitAndLaunch.submitSession, onSubmit: submitAndLaunch.onSubmit,
    submitSessionRef: submitAndLaunch.submitSessionRef,
    saveDraftRef: submitAndLaunch.saveDraftRef,
    ensureOpenSessionRef: submitAndLaunch.ensureOpenSessionRef,
    launchQuickSessionRef: submitAndLaunch.launchQuickSessionRef,
  });

  const onSelectLiveAgent = useCallback(
    (sessionId: string) => {
      core.setSearchViewOpen(false);
      core.setInboxViewOpen(false);
      core.setNotesViewOpen(false);
      core.setAutomationsViewOpen(false);
      core.setMemoryViewOpen(false);
      core.setNetworkViewOpen(false);
      core.setChatViewOpen(false);
      core.setDesignViewOpen(false);
      core.setSpaceSelection(null);
      onOpenApprovalSession(sessionId);
    },
    [core, onOpenApprovalSession],
  );

  return { ...orchestration, onSelectLiveAgent };
}

export function useWorkspaceTurnAndAgentHooks(opts: {
  core: WorkspaceCoreState;
  nav: WorkspacePinAndNav;
  derived: WorkspaceActiveAndStatus;
  bridge: WorkspaceBridgeAndPersistence;
  tabAndSession: WorkspaceTabAndSessionHooks;
}) {
  const { core, nav, derived, bridge, tabAndSession } = opts;

  const modelAndDrafts = useModelAndDrafts({
    sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    compactRef: core.compactRef, handoffAndClearRef: core.handoffAndClearRef,
    pendingPersist: core.pendingPersist, lastPersisted: core.lastPersisted,
    lastPersistedUserBlock: core.lastPersistedUserBlock,
    invalidateLoadedSession: tabAndSession.invalidateLoadedSession,
    setHistory: core.setHistory, setStoredLinkedSessions: core.setStoredLinkedSessions,
  });

  const submitAndLaunch = useSubmitAndLaunchHooks({
    core, nav, derived, tabAndSession, onSaveDraft: modelAndDrafts.onSaveDraft,
  });

  const watchersAndQueue = useWatchersQueueAndFallbackHooks(core, derived, submitAndLaunch.onSubmit);

  const besideAndControls = useBesideHandoffAndControls({
    core, nav, derived, bridge, tabAndSession, onSubmit: submitAndLaunch.onSubmit,
  });

  const orchAndLive = useOrchestrationAndLiveAgentHooks({
    core, nav, derived, tabAndSession, submitAndLaunch,
    onOpenApprovalSession: besideAndControls.onOpenApprovalSession,
    onStop: besideAndControls.onStop,
  });

  return {
    ...modelAndDrafts,
    ...submitAndLaunch,
    ...watchersAndQueue,
    ...besideAndControls,
    ...orchAndLive,
  };
}

export type WorkspaceTurnAndAgentHooks = ReturnType<typeof useWorkspaceTurnAndAgentHooks>;
