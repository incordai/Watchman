// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { HarnessEvent } from "../../core/types";

/*
 * CODEX'S BACKGROUND JOBS, for the heartbeat (the owner, 2026-11-15: it sees every agent's background
 * jobs the same way, through what each harness already reports). A Codex command that is still running
 * when its tool call returns stays an in-progress `commandExecution` item carrying the id of its PTY
 * process (app-server `v2/item.rs` `CommandExecution.process_id`), and Codex sends that item completed
 * when the process exits, after the turn if need be (`core/src/unified_exec/async_watcher.rs`
 * `spawn_exit_watcher`). So a command item still in progress with a process when its turn completes is
 * work the agent left running: its row is marked a background job, as Claude's are (`claude.ts`
 * `showBackgroundRows`), and its later completion settles it, which is what the heartbeat reads
 * (`sessions/model/heartbeat.ts` `backgroundJobReasons`). Called by `codex.ts` `handleNotification`.
 */

/** Command rows in progress with a process of their own, by call id, with their titles. */
export type OpenCommands = Map<string, { title: string }>;

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;

/**
 * Note one notification's command item: in progress with a process id, it is held (titled as the row
 * the adapter just raised for it, from `events`); any other state lets it go.
 */
export function noteCommandItem(open: OpenCommands, method: string, params: unknown, events: readonly HarnessEvent[]): void {
  if (method !== "item/started" && method !== "item/completed") return;
  const item = record(record(params)?.item);
  if (item?.type !== "commandExecution" || typeof item.id !== "string") return;
  const running = item.status === "inProgress" && typeof item.processId === "string" && item.processId !== "";
  if (!running) {
    open.delete(item.id);
    return;
  }
  const row = events.find((event) => (event.type === "tool.started" || event.type === "tool.updated") && event.callId === item.id);
  const title = (row && "title" in row && row.title) || open.get(item.id)?.title || "a command";
  open.set(item.id, { title });
}

/** The rows to mark as background jobs now that the turn has completed: every command still held. */
export function backgroundCommandRows(open: OpenCommands): HarnessEvent[] {
  return [...open].map(([callId, { title }]): HarnessEvent => ({ type: "tool.started", callId, title, kind: "execute", status: "in_progress", background: true }));
}
