// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { type HarnessId, type Session } from "../../sessions/model/session";
import { pathKey } from "../../../shared/lib/paths";
import type { ApprovalDecision } from "../../../integrations/harness/core/types";
import type { UserQuestionReply } from "../../sessions/model/userQuestion";
import type { OrchestrationRun, OrchestrationTask, OrchestrationWorkspace } from "./orchestrationState";

/*
 * What the desktop does for the ONE orchestrator, the memory engine's (the owner, 2026-11-18: "only one orchestration,
 * not 2 duplicate, and better in Inmem"; Inmem `agents/orchestration`). The engine plans, schedules and decides; Watchman
 * starts the agent sessions, makes and merges the worker checkouts, and reports back (`engine/engineOrchestrator.ts`,
 * through the host `app/hooks/useOrchestrationHost.ts`). Watchman's own client-side orchestrator, which planned and
 * scheduled here, was removed that day; this file keeps only the host contract and the helpers the rest of the app
 * shares.
 */

export {
  orchestrationCheckoutCwd,
  orchestrationProjectCwd,
  orchestrationWorkspace,
  workspaceIdentity,
} from "./orchestrationState";
export type {
  DispatchStage,
  DispatchState,
  OrchestrationDispatch,
  OrchestrationRun,
  OrchestrationTask,
  OrchestrationWorkspace,
  TaskStatus,
  WorkspacePolicy,
} from "./orchestrationState";

/** How an agent's turn ended, as the host reports it. */
export type ControlOutcome = {
  status: "completed" | "failed" | "cancelled";
  text: string;
  error?: string;
};

export type WorkerPreparation = {
  scratchDir?: string;
  workspace: OrchestrationWorkspace;
};

/** What the host does for a run: Watchman's sessions, checkouts and turns (`useOrchestrationHost.ts`). */
export type OrchestrationHost = {
  session(id: string): Session | undefined;
  sessions(): Session[];
  choices(): { harness: HarnessId; models: { id: string; name: string }[] }[];
  createWorker(run: OrchestrationRun, task: OrchestrationTask): Promise<WorkerPreparation>;
  integrateWorker(run: OrchestrationRun, task: OrchestrationTask): Promise<{ files: string[]; alreadyApplied: number }>;
  /** Returns false when unreviewed changes require the worktree to be kept. */
  cleanupWorker(run: OrchestrationRun, task: OrchestrationTask, onlyIfUnchanged: boolean): Promise<boolean>;
  submit(id: string, text: string, done: (outcome: ControlOutcome) => void): void;
  stop(id: string): Promise<void>;
  /** Redirect a worker mid-turn, without discarding what it has already done. */
  steer(id: string, text: string): Promise<void>;
  /** Answer on a worker's behalf; the lead, not the user, decides. */
  respondApproval(id: string, requestId: number, decision: ApprovalDecision): void;
  answerQuestion(id: string, requestId: number, reply: UserQuestionReply): void;
  /**
   * A finished run's workers are cleared (the owner's design, step 8: "clear the sub-agents"): each worker's agent is
   * stopped and its session saved and archived, so it leaves the lead's panel and stays in history. Called once, when
   * the engine reports the run finished (`engine/engineOrchestrator.ts` adopt).
   */
  clearWorkers(run: OrchestrationRun): Promise<void>;
};

/** Two checkout paths name the same folder (separators and case as the platform compares them). */
export const sameCheckout = (a: string, b: string) => pathKey(a.replace(/\\/g, "/")) === pathKey(b.replace(/\\/g, "/"));

/** The assignment envelope the engine appends to a worker's turn (Inmem `text.rs` worker_turn_prompt). */
const ASSIGNMENT_BLOCK = /(?:\r?\n[ \t]*)*<watchman_assignment\b[^>]*>[\s\S]*?<\/watchman_assignment>/gi;

/** Task text a person should see: the assignment envelope stays in the send. */
export function visibleUserPrompt(text: string): string {
  return text.replace(ASSIGNMENT_BLOCK, "").trimEnd();
}

/**
 * Quote the executable for the shell the lead runs in, and only when needed.
 * The path is absolute, so a leading slash means a POSIX shell — where a
 * backslash escapes rather than separates, and so is never safe bare.
 */
export function shellPath(path: string): string {
  if (path.startsWith("/")) return /^[A-Za-z0-9._/:-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`;
  return /[\s"]/.test(path) ? `"${path.replace(/"/g, "")}"` : path;
}
