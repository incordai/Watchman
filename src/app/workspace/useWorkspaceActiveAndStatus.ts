// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useMemo, useRef } from "react";
import { setsEqual } from "../workspaceSessionModel";
import { providerSignInRequestKey } from "../workspaceTabModel";
import { useHarnessPipeline } from "../hooks/useHarnessPipeline";
import { usageProvidersFor } from "../../features/providers/model/usageProviders";
import {
  focusedFileTab,
  type FilePaneTab,
  type WorkspaceTab,
} from "../../features/workspace/model/layout";
import { findProjectTerminal } from "../../features/projects/model/projectTerminal";
import { listRunningTerminals } from "../../features/terminal/model/terminalTab";
import {
  isLiveHarness,
  latestTurnNeedsHarnessLogin,
  refreshHarnessCatalogs,
} from "../../integrations/harness";
import { supportsHarnessLogin } from "../../integrations/harness/core/authSupport";
import { DEFAULT_PROVIDER_ACCOUNT_ID } from "../../features/providers/model/providerAccounts";
import {
  sessionNeedsInput,
  type Session,
} from "../../features/sessions/model/session";
import { syncDockBadge } from "../../features/notifications/model/dockBadge";
import { liveAgentsFromSessions } from "../../features/sessions/model/liveAgents";
import { worktreeAgentsFromSessions } from "../../features/source-control/model/worktreeActivity";
import { approvalNotices } from "../../features/notifications/model/approvalToast";
import { useUnseenFinishedSessions } from "../../features/sessions/hooks/useUnseenFinishedSessions";
import {
  loadNotificationsEnabled,
  probeNotificationPermission,
} from "../../features/notifications/model/notifications";
import { useInputNotifications } from "../../features/notifications/hooks/useInputNotifications";
import { useWorkspaceActiveSidebar } from "./useWorkspaceActiveSidebar";
import type { WorkspaceCoreState } from "./useWorkspaceCoreState";
import type { WorkspacePinAndNav } from "./useWorkspacePinAndNav";

function buildUsageSession(active: Session | undefined) {
  if (!active) return undefined;
  const hasUserBlock = active.blocks.some((b) => b.role === "user");
  return {
    id: active.id,
    harness: active.harness,
    model: active.model,
    authRequired: latestTurnNeedsHarnessLogin(active.blocks),
    providerAccountId:
      active.providerAccountId ?? (hasUserBlock ? DEFAULT_PROVIDER_ACCOUNT_ID : undefined),
  };
}

function buildSignInRequest(active: Session | undefined) {
  if (!active || !supportsHarnessLogin(active.harness) || !latestTurnNeedsHarnessLogin(active.blocks)) {
    return null;
  }
  return {
    key: providerSignInRequestKey(active),
    sessionId: active.id,
    harness: active.harness,
  };
}

function useProviderUsageAndTerminals(
  core: WorkspaceCoreState,
  active: Session | undefined,
  activeTab: WorkspaceTab | undefined,
) {
  const activeHarness = active?.harness;
  useEffect(() => {
    if (!activeHarness || !isLiveHarness(activeHarness)) return;
    void refreshHarnessCatalogs([activeHarness]);
  }, [activeHarness]);

  const usageProviders = useMemo(
    () => usageProvidersFor(active?.harness, active?.model),
    [active?.harness, active?.model],
  );
  const usageSession = useMemo(
    () => buildUsageSession(active),
    [active?.id, active?.harness, active?.model, active?.blocks, active?.providerAccountId],
  );
  const activeProviderSignInRequest = useMemo(() => buildSignInRequest(active), [active]);

  useEffect(() => {
    if (!activeProviderSignInRequest) return;
    if (core.seenProviderSignInRequests.has(activeProviderSignInRequest.key)) return;
    core.seenProviderSignInRequests.add(activeProviderSignInRequest.key);
    core.setProviderSignInRequest(activeProviderSignInRequest);
  }, [activeProviderSignInRequest, core.seenProviderSignInRequests, core.setProviderSignInRequest]);

  useEffect(() => {
    if (core.providerSignInRequest && active?.id !== core.providerSignInRequest.sessionId) {
      core.setProviderSignInRequest(null);
    }
  }, [active?.id, core.providerSignInRequest, core.setProviderSignInRequest]);

  const runningTerminals = useMemo(() => {
    const files: FilePaneTab[] = [];
    const dock = findProjectTerminal(core.projectTerminals, core.projectCwd);
    if (dock) files.push(...dock.pane.files);
    for (const tab of core.tabs) {
      for (const pane of tab.terminalPanes ?? []) files.push(...pane.files);
    }
    return listRunningTerminals(files);
  }, [core.projectCwd, core.projectTerminals, core.tabs]);

  const runningTerminalOpen = useMemo(() => {
    const ids = new Set(runningTerminals.map((t) => t.id));
    if (core.currentProjectDock?.open && core.currentProjectDock.pane.files.some((f) => ids.has(f.id))) {
      return true;
    }
    const focused = activeTab ? focusedFileTab(activeTab) : undefined;
    return Boolean(focused && ids.has(focused.id));
  }, [activeTab, core.currentProjectDock, runningTerminals]);

  return { usageProviders, usageSession, runningTerminals, runningTerminalOpen };
}

function collectFlaggedSessionIds(sessions: Session[], predicate: (s: Session) => boolean) {
  const ids = new Set<string>();
  for (const s of sessions) {
    if (!predicate(s)) continue;
    ids.add(s.id);
    if (s.orchestrationLeadId) ids.add(s.orchestrationLeadId);
  }
  return ids;
}

export function useWorkspaceActiveAndStatus(core: WorkspaceCoreState, nav: WorkspacePinAndNav) {
  const pipeline = useHarnessPipeline({
    sessionsRef: core.sessionsRef,
    setSessions: core.setSessions,
    harnessQueued: core.harnessQueued,
    harnessFlush: core.harnessFlush,
    turnGen: core.turnGen,
    memoryPrimed: core.memoryPrimed,
    toolsPrimed: core.toolsPrimed,
    getActiveSessionId: () => core.activeSessionIdRef.current,
    tabsRef: core.tabsRef,
    activeTabIdRef: core.activeTabIdRef,
    foregroundSurfaceRef: core.foregroundSurfaceRef,
    projectCwdRef: core.projectCwdRef,
    projectTerminalsRef: core.projectTerminalsRef,
    lastDockSideRef: core.lastDockSideRef,
    readProjectReturnMemory: nav.readProjectReturnMemory,
    resumed: core.resumed,
  });

  const activeDerived = useWorkspaceActiveSidebar(core);
  const usageAndTerminals = useProviderUsageAndTerminals(
    core,
    activeDerived.active,
    activeDerived.activeTab,
  );

  const nextBusySessionIds = useMemo(
    () => collectFlaggedSessionIds(core.sessions, (s) => Boolean(s.busy)),
    [core.sessions],
  );
  const busySessionIdsRef = useRef(nextBusySessionIds);
  if (!setsEqual(busySessionIdsRef.current, nextBusySessionIds)) {
    busySessionIdsRef.current = nextBusySessionIds;
  }
  const busySessionIds = busySessionIdsRef.current;

  const nextApprovalSessionIds = useMemo(
    () => collectFlaggedSessionIds(core.sessions, sessionNeedsInput),
    [core.sessions],
  );
  const approvalSessionIdsRef = useRef(nextApprovalSessionIds);
  if (!setsEqual(approvalSessionIdsRef.current, nextApprovalSessionIds)) {
    approvalSessionIdsRef.current = nextApprovalSessionIds;
  }
  const approvalSessionIds = approvalSessionIdsRef.current;

  const activeSessionId = core.inboxViewOpen
    ? core.inboxAskPortal?.sessionId
    : activeDerived.active?.id;
  core.activeSessionIdRef.current = activeSessionId;

  useInputNotifications(core.sessions, activeSessionId);
  useEffect(() => {
    if (loadNotificationsEnabled()) void probeNotificationPermission();
  }, []);

  const unseenFinishedIds = useUnseenFinishedSessions(core.sessions, busySessionIds, activeSessionId);
  const liveAgents = useMemo(
    () => (core.liveAgentsEnabled ? liveAgentsFromSessions(core.sessions, unseenFinishedIds) : []),
    [core.liveAgentsEnabled, core.sessions, unseenFinishedIds],
  );
  const worktreeAgents = useMemo(() => worktreeAgentsFromSessions(core.sessions), [core.sessions]);
  const approvalToasts = useMemo(
    () => approvalNotices(core.sessions, { questionPopups: core.questionPopups }),
    [core.questionPopups, core.sessions],
  );

  useEffect(() => {
    syncDockBadge(core.sessions);
  }, [core.sessions]);

  return {
    ...pipeline,
    ...activeDerived,
    ...usageAndTerminals,
    busySessionIds,
    approvalSessionIds,
    activeSessionId,
    unseenFinishedIds,
    liveAgents,
    worktreeAgents,
    approvalToasts,
  };
}

export type WorkspaceActiveAndStatus = ReturnType<typeof useWorkspaceActiveAndStatus>;
