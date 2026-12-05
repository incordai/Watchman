// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Session } from "./session";

/*
 * WHAT THE AGENT IS WAITING ON, said on the turn's live line instead of a bare clock (the owner,
 * 2026-11-11: "it should show the agent waiting for its background test to complete, and
 * waiting in the queue because another agent is using all the resources"). Read from the turn
 * itself: the engine's answer to a build or test run that found the machine busy
 * (`QUEUED, not refused: ...`, engine `cli/run_queue.rs` queued_reason), a `queue-wait` the agent
 * runs in the background, and the background tasks the agent left running.
 */

/** The engine's answer to a run it queued, wherever the agent's tool result carries it. */
const QUEUED = /QUEUED, not refused: the machine is busy with `([^`]*)`.*?\(place (\d+)/s;
/** The engine's wait for a queued job (`queue-wait --ticket ...`). */
const QUEUE_WAIT = /\bqueue-wait\b/;
/** How much of a command the line shows. */
const SHOWN_CHARS = 60;

const shown = (text: string) => (text.length > SHOWN_CHARS ? `${text.slice(0, SHOWN_CHARS)}…` : text);

/**
 * What `session`'s current turn is waiting on, or undefined when it is simply working (the line
 * shows the clock). Called by `ui/SessionPane.tsx` as the transcript's `liveStatus`.
 */
export function sessionWaitStatus(session: Pick<Session, "blocks" | "backgroundTasks">): string | undefined {
  const blocks = session.blocks;
  let lastUser = -1;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    if (blocks[i]!.role === "user") {
      lastUser = i;
      break;
    }
  }
  const tools = blocks.slice(lastUser + 1).filter((block) => block.role === "tool");
  const last = tools[tools.length - 1];
  const queued = last ? QUEUED.exec(last.tool?.detail ?? "") : null;
  if (queued) {
    const holder = shown((queued[1] ?? "").replace(/`/g, "").trim());
    return holder
      ? `Waiting in agent queue (place ${queued[2]}): another agent is running ${holder}; this runs automatically next`
      : `Waiting in agent queue (place ${queued[2]}): another agent is using the machine; this runs automatically next`;
  }
  const waiting = tools.some(
    (block) => block.tool?.background && QUEUE_WAIT.test(`${block.tool.title ?? ""} ${block.tool.detail ?? ""}`) && block.tool.status !== "completed",
  );
  if (waiting) return "Waiting in agent queue for its build or test to run";
  const background = session.backgroundTasks ?? [];
  if (background.length === 1) return `Waiting for background job: ${shown(background[0]!)}`;
  if (background.length > 1) return `Waiting for ${background.length} background jobs: ${shown(background[0]!)} and more`;
  return undefined;
}
