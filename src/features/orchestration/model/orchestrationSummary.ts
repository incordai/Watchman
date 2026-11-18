// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { OrchestrationRun, TaskStatus } from "./orchestration";
import { sessionNeedsInput, type HarnessId, type Session } from "../../sessions/model/session";
import { LANE_LABEL, laneOf, type Lane } from "./workerLanes";

/**
 * Small history projection; never includes prompts, results or credentials. A live run's tasks carry
 * their lane (`workerLanes.ts`): its state and the worker's last step, a tool call's title on one line
 * with any token-like string hidden.
 */
export type OrchestrationSummary = {
  status: OrchestrationRun["status"];
  live?: boolean;
  tasks: {
    sessionId: string;
    title: string;
    harness: HarnessId;
    model: string;
    status: TaskStatus;
    needsInput?: boolean;
    lane?: Lane;
  }[];
};

export function summarizeOrchestration(
  run: OrchestrationRun,
  sessions: readonly Session[],
): OrchestrationSummary {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  return {
    status: run.status,
    live: true,
    tasks: run.tasks.map(({ sessionId, title, harness, model, status }) => {
      const worker = byId.get(sessionId);
      const needsInput = !!worker && sessionNeedsInput(worker);
      return {
        sessionId,
        title,
        harness,
        model,
        status,
        needsInput,
        lane: laneOf({ status, needsInput }, worker),
      };
    }),
  };
}

/**
 * A lane's word in a live run: "Waiting on a test" where the worker runs one, else the task's own
 * label (`orchestrationTaskLabel`), which already says why a stuck one is stuck. A saved run keeps
 * its saved labels.
 */
export function laneLabel(task: OrchestrationSummary["tasks"][number], summary: OrchestrationSummary): string {
  if (summary.live && !task.needsInput && task.lane?.state === "testing") return LANE_LABEL.testing;
  return orchestrationTaskLabel(task, summary);
}

export function orchestrationTaskLabel(
  task: OrchestrationSummary["tasks"][number],
  summary: OrchestrationSummary,
): string {
  if (task.needsInput) return "Needs input";
  if (
    !summary.live &&
    ["running", "cancelling", "queued"].includes(task.status)
  )
    return "Saved";
  if (summary.status === "paused" && task.status === "queued") return "Paused";
  return {
    queued: "Queued",
    running: "Working",
    cancelling: "Stopping",
    completed: "Done",
    failed: "Failed",
    blocked: "Needs review",
    interrupted: "Interrupted",
    cancelled: "Cancelled",
  }[task.status];
}
