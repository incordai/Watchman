// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import type { SessionDeleteChoice } from "../../features/sessions/ui/DeleteSessionDialog";
import type { CloseConfirmation } from "../../features/sessions/model/closeSession";
import type { HarnessId } from "../../features/sessions/model/session";
import type { OrchestrationWorkerDetail } from "../../features/orchestration/ui/OrchestrationActions";
import type { AdminRequest } from "../../features/agent-app/model/agentTools";
import type { WindowTransferPayload } from "../model/windowTransfer";
import type { ResumedWorkspace } from "../model/appLifecycle";
import type { InstalledUpdate } from "../model/updateNotice";

export type AppProps = {
  windowTransfer?: WindowTransferPayload | null;
  resumed?: ResumedWorkspace | null;
  installedUpdate?: InstalledUpdate | null;
  history?: SessionSummary[];
  historyCwd?: string | null;
};

export type SessionDeleteDialogState = {
  title: string;
  unusedWorktree?: string;
  close?: CloseConfirmation;
  resolve: (choice: SessionDeleteChoice) => void;
};

export type ProviderSignInRequestState = {
  key: string;
  sessionId: string;
  harness: HarnessId;
};

export type WorkerDetailRequestState = {
  leadId: string;
  workers: OrchestrationWorkerDetail[];
};

export type AdminAskState = {
  request: AdminRequest;
  answer: (allowed: boolean) => void;
};

export type RefusedFolderState = {
  folder: string;
  place: string;
};

export type PhoneSurface =
  | "chat"
  | "design"
  | "inbox"
  | "automations"
  | "memory"
  | "notes"
  | "network"
  | "search"
  | "settings"
  | "workspace";
