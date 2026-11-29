// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { HarnessEvent } from "../../integrations/harness";
import type {
  Attachment,
  HarnessId,
  Session,
  TurnIntent,
} from "../../features/sessions/model/session";
import type { ResumeLog } from "../../features/sessions/model/agentWatch";
import type { MemoryPriming } from "../../features/sessions/model/memoryPriming";
import type { MemoryHandoffWrite } from "../../features/sessions/model/memoryHandoff";
import type { HandoffComposerCard, pendingComposerSwitch } from "../../features/sessions/model/handoff";
import type {
  createEditedResendAttempt,
  createEditedResendCoordinator,
} from "../../features/sessions/model/editLastTurn";
import type { NoteComposerCard } from "../../features/notes";
import type { OrchestrationProposal } from "../../features/orchestration/model/orchestrationPlan";
import type { ControlOutcome } from "../../features/orchestration/model/orchestration";
import type { synchronizeProjectLocation } from "../../features/projects/model/projectLocation";
import type { beginTurnSpeech } from "../../features/voice/model/turnSpeech";
import type { StageJob } from "../../features/orchestration/model/orchestrationStage";
import type { Submit, SubmitOptions } from "../workspaceSubmit";
import type { useWorkspaceNavigation } from "./useWorkspaceNavigation";

export type SubmitSessionInput = {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  activeSessionIdRef: MutableRefObject<string | undefined>;
  agentResumes: MutableRefObject<ResumeLog>;
  deadAgentResume: MutableRefObject<(sessionId: string, reason: string) => void>;
  turnGen: MutableRefObject<Map<string, number>>;
  memoryPrimed: MutableRefObject<MemoryPriming>;
  toolsPrimed: MutableRefObject<MemoryPriming>;
  handoffWrites: MutableRefObject<Map<string, Promise<MemoryHandoffWrite>>>;
  editedResends: ReturnType<typeof createEditedResendCoordinator>;
  projectLocationSyncs: MutableRefObject<
    Map<string, ReturnType<typeof synchronizeProjectLocation>>
  >;
  removingSessionIds: MutableRefObject<Set<string>>;
  removingWorktreePaths: MutableRefObject<Set<string>>;
  switchingWorktrees: MutableRefObject<Map<string, string>>;
  workspacePins: MutableRefObject<Map<string, string>>;
  submitAfterProjectSyncRef: MutableRefObject<Submit>;
  workspaceNavigation: ReturnType<typeof useWorkspaceNavigation>;
  enqueueHarnessEvent: (sessionId: string, event: HarnessEvent) => void;
  flushHarnessEvents: () => void;
  dismissNoticesForContinuedSession: (sessionId: string) => void;
  applyProjectLocationChange: (from: string, to: string) => Promise<void>;
};

export type ValidatedSubmitTurn = {
  sessionId: string;
  text: string;
  attachments: Attachment[];
  options?: SubmitOptions;
  stage?: StageJob;
  current: Session;
  draftBlock?: Session["blocks"][number];
  editedResend?: NonNullable<ReturnType<typeof createEditedResendAttempt>>;
  editedProviderTurnId?: string;
  intent: TurnIntent;
  approvedPlan?: Session["blocks"][number];
  noteCard?: NoteComposerCard;
  handoffCard?: HandoffComposerCard;
  initialWorkCwd: string;
  createDraftWorktree: boolean;
  providerAccountId?: string;
  submittedText: string;
  operatorMatched: boolean;
  operatorAccess: boolean;
  promptText: string;
  rawCommand: boolean;
  ciContext?: string;
  harnessText: string;
  pendingSwitch: ReturnType<typeof pendingComposerSwitch>;
};

export type LiveTurnExecutionContext = {
  input: SubmitSessionInput;
  v: ValidatedSubmitTurn;
  gen: number;
  turnClock: ReturnType<typeof beginTurnSpeech>;
  noProjectFolder: boolean;
  isFirstTurn: boolean;
  placeholderTitle: boolean;
  titleSeed: string;
  live: boolean;
  queuedHandoff: { from: HarnessId; note?: string } | null;
  commitSubmittedTurn: () => void;
};

export type TurnRunState = {
  workCwd: string;
  proposalId?: string;
  proposalDraft?: OrchestrationProposal;
  completedProposal?: OrchestrationProposal;
  controlOutcome: ControlOutcome;
  controlText: string;
  proposalText: string;
  nativeProposalText: string;
  wrap: { from: HarnessId; note?: string } | null;
  planEventKey: string;
  nativePlanSeen: boolean;
  providerFailureSeen: boolean;
  buildSucceeded: boolean;
};

export type TurnEventRouter = {
  routeTurnEvent: (event: HarnessEvent) => void;
  acceptEditedResend: () => void;
  recoverEditedResend: () => void;
  revealHandoff: () => void;
};
