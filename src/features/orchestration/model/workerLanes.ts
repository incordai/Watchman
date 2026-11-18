// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Session } from "../../sessions/model/session";
import type { TaskStatus } from "./orchestration";

/*
 * WORKER STATUS LANES (the owner, 2026-11-15): while a lead runs sub-agents, one live lane per to-do
 * says who has it, its state and its last step. Nothing new is tracked: the state is the task's own
 * status in the orchestrator (`orchestration.ts`), the answer it waits on (`sessionNeedsInput`), and
 * what the worker's session is doing now: a test command still running in its current turn makes it
 * "waiting on a test". The last step is the worker's last tool call, else its last words, on one
 * short line with any long token-like string hidden. Read by `orchestrationSummary.ts` (the run's
 * summary carries each task's lane) and shown by `SidebarSessionCard.tsx` OrchestrationTooltip and
 * `ui/OrchestrationSidebarAgents.tsx`.
 */

export type LaneState = "queued" | "working" | "testing" | "blocked" | "done" | "stopped";

export const LANE_LABEL: Record<LaneState, string> = {
  queued: "Queued",
  working: "Working",
  testing: "Waiting on a test",
  blocked: "Blocked",
  done: "Done",
  stopped: "Stopped",
};

export type Lane = { state: LaneState; lastStep?: string };

/** A tool call still under way (the statuses `heartbeat.ts` counts as running). */
const RUNNING = new Set(["", "in_progress", "pending", "running"]);

/** The common test runners, as a command line names them. */
const TEST_COMMAND = new RegExp(
  [
    String.raw`\b(npm|pnpm|yarn|bun)\s+(run\s+)?test\b`,
    String.raw`\b(vitest|jest|pytest|nextest)\b`,
    String.raw`\bcargo\s+test\b`,
    String.raw`\bgo\s+test\b`,
    String.raw`\b(mvn|mvnw)\s+test\b`,
    String.raw`\bgradlew?\s+test\b`,
    String.raw`\bplaywright\s+test\b`,
    String.raw`\bdotnet\s+test\b`,
  ].join("|"),
  "i",
);

/** Whether a command line runs tests. */
export function isTestCommand(text: string): boolean {
  return TEST_COMMAND.test(text);
}

/** The blocks of the worker's current turn: everything after its last message from the lead. */
function currentTurn(blocks: readonly Session["blocks"][number][]): readonly Session["blocks"][number][] {
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    if (blocks[i]!.role === "user") return blocks.slice(i + 1);
  }
  return blocks;
}

/** A test still running in the worker's current turn, a background one included. */
function testing(worker: Pick<Session, "blocks">): boolean {
  return currentTurn(worker.blocks).some((block) => {
    const tool = block.tool;
    if (!tool || !RUNNING.has((tool.status ?? "").toLowerCase())) return false;
    return isTestCommand(`${tool.title ?? ""} ${tool.detail ?? ""}`);
  });
}

/** The longest last step shown. */
const STEP_CHARS = 90;
/** A run of letters and digits this long, with both in it, reads as a key or token and is hidden. */
const TOKEN_LIKE = /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g;

function oneLine(text: string): string | undefined {
  const line = text.split("\n").map((part) => part.trim()).find(Boolean);
  if (!line) return undefined;
  const clean = line.replace(TOKEN_LIKE, "…").replace(/\s+/g, " ");
  return clean.length > STEP_CHARS ? `${clean.slice(0, STEP_CHARS - 1).trimEnd()}…` : clean;
}

/** The worker's last step: its last tool call's title, else the first line of its last words. */
export function lastStep(blocks: readonly Session["blocks"][number][]): string | undefined {
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i]!;
    if (block.role === "tool" && block.tool?.title?.trim()) return oneLine(block.tool.title);
    if (block.role === "assistant" && block.text.trim()) return oneLine(block.text);
  }
  return undefined;
}

/** One to-do's lane, from its status, the answer it waits on, and its worker's session when it has one. */
export function laneOf(
  task: { status: TaskStatus; needsInput?: boolean },
  worker: Pick<Session, "blocks"> | undefined,
): Lane {
  const step = worker ? lastStep(worker.blocks) : undefined;
  const lane = (state: LaneState): Lane => (step ? { state, lastStep: step } : { state });
  if (task.needsInput) return { state: "blocked", lastStep: "Waiting for your answer" };
  switch (task.status) {
    case "completed":
      return lane("done");
    case "cancelled":
      return lane("stopped");
    case "failed":
    case "blocked":
    case "interrupted":
      return lane("blocked");
    case "queued":
      return lane("queued");
    case "running":
    case "cancelling":
      return lane(worker && testing(worker) ? "testing" : "working");
  }
}
