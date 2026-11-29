// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type {
  RuntimeMode,
  TaskListItem,
} from "../../../../features/sessions/model/session";
import type { UserQuestionReply } from "../../../../features/sessions/model/userQuestion";
import type {
  ApprovalDecider,
  ApprovalDecision,
  HarnessEvent,
} from "../../core/types";
import type { ClaudeControlResponse } from "./claudeProtocol";

/**
 * A PermissionRequest hook can decide before the user touches the prompt; Claude
 * then cancels the control request out from under us. That is not a rejection,
 * so it gets its own outcome instead of being folded into "deny".
 */
export type ApprovalOutcome = ApprovalDecision | "cancelled";

export type PendingApproval = {
  requestId: string;
  input: Record<string, unknown>;
  resolve: (decision: ApprovalOutcome) => void;
  /** Who answered, set just before `resolve`, for the session event log. */
  decidedBy?: ApprovalDecider;
};

export type PendingQuestion = {
  requestId: string;
  event: Extract<HarnessEvent, { type: "question.asked" }>;
  /** Who answered, set just before `resolve`, for the session event log. */
  decidedBy?: ApprovalDecider;
  resolve: (reply: UserQuestionReply | "cancelled") => void;
};

export type InFlightTool = {
  id: string;
  name: string;
  input: Record<string, unknown>;
  partialJson: string;
  title: string;
};

export type LiveAgentTask = {
  taskId: string;
  toolUseId?: string;
  description: string;
  backgrounded: boolean;
};

export type BackgroundTask = {
  description: string;
  toolUseId?: string;
};

export type Live = {
  cwd: string;
  claudeSessionId: string;
  providerAccountId?: string;
  runtimeMode: RuntimeMode;
  planning: boolean;
  settingsKey: string;
  onEvent: (event: HarnessEvent) => void;
  approvals: Map<number, PendingApproval>;
  questions: Map<number, PendingQuestion>;
  visibleQuestionId: number | null;
  nextApprovalUiId: number;
  nextControlId: number;
  toolsByIndex: Map<number, InFlightTool>;
  toolsById: Map<string, InFlightTool>;
  agentTasks: Map<string, LiveAgentTask>;
  /** Answers awaited for control requests we sent, by request id (`stopClaudeTask`). */
  controlWaiters: Map<string, (response: ClaudeControlResponse) => void>;
  /**
   * Every task Claude still runs for this session, by id: subagents, shells it
   * backgrounded, monitors. Each one ends in a notification that wakes Claude
   * for another turn, so the Watchman turn stays open until they are done.
   */
  backgroundTasks: Map<string, BackgroundTask>;
  /** Rows shown for tasks still running when Claude yielded, by task id. */
  backgroundRows: Map<string, string>;
  /** A task finished after Claude yielded; its follow-up turn is on the way. */
  awaitingResume: ReturnType<typeof setTimeout> | null;
  /** Last background list sent to the UI, to skip repeats. */
  backgroundKey: string;
  /** Finished-subagent notes held until Claude picks the thread back up. */
  taskNotes: string[];
  /** TaskCreate/TaskUpdate items, keyed by Claude's task id. */
  claudeTasks: Map<string, TaskListItem>;
  turnResultSeen: boolean;
  /** Latest `rate_limit_event` refused requests; reported when the turn ends. */
  usageLimit: { resetsAt?: number } | null;
  cancelled: boolean;
  muteUpdates: boolean;
  turns: Promise<void>;
  turnDone: (() => void) | null;
  turnFailed: ((error: Error) => void) | null;
  turnEndPending: boolean;
  activeTurn: boolean;
  initDone: (() => void) | null;
  initialized: boolean;
  emittedAssistant: string;
  emittedReasoning: string;
  pendingAssistantBoundary: boolean;
  manualCompaction: boolean;
  compactionConfirmed: boolean;
  /**
   * A compaction boundary landed during the turn in flight.
   *
   * Claude's turn `result` describes the last main-loop request it sent. When
   * the summary is the last thing the turn did, that request was made against
   * the conversation the compaction then replaced, so the result's level is
   * not a reading of the window. Its window is still valid — compaction does
   * not change the model — so only the level is withheld.
   */
  compactedThisTurn: boolean;
  /**
   * Model the main loop last used, which is how `modelUsage` keys its ledger.
   *
   * Subagent traffic is skipped everywhere the context level is read, so this
   * names the window that level was measured against. It is deliberately not
   * seeded from what we asked for: Claude can fall back to another model when a
   * window is refused, and whatever actually served the turn is the window that
   * filled up.
   */
  model?: string;
};

export type Resume = {
  sessionId: string;
  cwd: string;
  providerAccountId?: string;
};

/**
 * How long a finished background task may take to wake Claude before the turn
 * is let go anyway. The follow-up turn normally starts within a second or two.
 */
export const RESUME_GRACE_MS = 15_000;

/** Task-list block key for TaskCreate/TaskUpdate items. */
export const CLAUDE_TASKS_KEY = "claude-tasks";
