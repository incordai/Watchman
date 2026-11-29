// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { HarnessEvent } from "../../integrations/harness";
import type { Session } from "../../features/sessions/model/session";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import type { AdminRequest } from "../../features/agent-app/model/agentTools";
import type { NewProjectAsk } from "../model/newProjectHost";
import type { orchestrator } from "../../features/orchestration/model/orchestrator";
import type { OrchestrationWorkerDetail } from "../../features/orchestration/ui/OrchestrationActions";
import type { WorkspaceTab } from "../../features/workspace/model/layout";
import type {
  DockSide,
  ProjectTerminalDock as ProjectTerminal,
} from "../../features/projects/model/projectTerminal";
import type { Submit } from "../workspaceSubmit";
import type { useSessionLaunch } from "./useSessionLaunch";

type SessionLaunch = ReturnType<typeof useSessionLaunch>;
export type WorkerDetailRequest = { leadId: string; workers: OrchestrationWorkerDetail[] };
export type AdminAsk = { request: AdminRequest; answer: (allowed: boolean) => void };

export type OrchestrationHostInput = {
  sessions: Session[];
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  tabs: WorkspaceTab[];
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  setTabs: Dispatch<SetStateAction<WorkspaceTab[]>>;
  activeTabId: string;
  setActiveTabId: (id: string) => void;
  setComposerFocused: Dispatch<SetStateAction<boolean>>;
  setHistory: Dispatch<SetStateAction<SessionSummary[]>>;
  setStoredLinkedSessions: Dispatch<SetStateAction<SessionSummary[]>>;
  projectCwdRef: MutableRefObject<string>;
  projectTerminalsRef: MutableRefObject<ProjectTerminal[]>;
  setProjectTerminals: Dispatch<SetStateAction<ProjectTerminal[]>>;
  lastDockSideRef: MutableRefObject<DockSide | null>;
  orchestrationRuns: ReturnType<typeof orchestrator.snapshot>;
  inspectedWorkerId: string | null;
  setInspectedWorkerId: Dispatch<SetStateAction<string | null>>;
  workerDetailRequest: WorkerDetailRequest | null;
  setWorkerDetailRequest: Dispatch<SetStateAction<WorkerDetailRequest | null>>;
  adminAskPending: MutableRefObject<boolean>;
  setAdminAsk: Dispatch<SetStateAction<AdminAsk | null>>;
  newProjectAskPending: MutableRefObject<boolean>;
  setNewProjectAsk: Dispatch<SetStateAction<NewProjectAsk | null>>;
  onProjectCreated: (sessionId: string, path: string) => void;
  appReceipts: MutableRefObject<Map<string, { signature: string; promise: Promise<unknown> }>>;
  enqueueHarnessEvent: (sessionId: string, event: HarnessEvent) => void;
  flushHarnessEvents: () => void;
  checkOpenWorktreeFiles: (path: string) => void;
  focusOpenSession: (sessionId: string) => boolean;
  ensureOpenSession: (sessionId: string) => Promise<Session | null>;
  onSelectHistorySession: (sessionId: string) => Promise<void>;
  onOpenApprovalSession: (sessionId: string) => void;
  onStop: (sessionId: string, managed?: boolean) => void;
  submitSession: Submit;
  onSubmit: SessionLaunch["onSubmit"];
  submitSessionRef: SessionLaunch["submitSessionRef"];
  saveDraftRef: SessionLaunch["saveDraftRef"];
  ensureOpenSessionRef: SessionLaunch["ensureOpenSessionRef"];
  launchQuickSessionRef: SessionLaunch["launchQuickSessionRef"];
};
