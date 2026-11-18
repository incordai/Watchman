// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { HarnessEvent } from "../../integrations/harness/core/types";

export type ScheduledFlush = { kind: "raf" | "timeout"; id: number };

/**
 * How long output for a session nobody is looking at waits before it is
 * applied. Background sessions only feed the sidebar and badges, so a slower
 * cadence costs nothing visible and saves a whole-app render per tick.
 */
export const BACKGROUND_FLUSH_MS = 250;

export function cancelScheduledFlush(handle: ScheduledFlush | null) {
  if (!handle) return;
  if (handle.kind === "raf") cancelAnimationFrame(handle.id);
  else clearTimeout(handle.id);
}

/** Hidden output must keep advancing without driving the whole UI at 60–120Hz. */
export function scheduleHarnessFlush(
  run: () => void,
  foreground: boolean,
): ScheduledFlush {
  if (document.hidden || !foreground) {
    return { kind: "timeout", id: window.setTimeout(run, BACKGROUND_FLUSH_MS) };
  }
  return { kind: "raf", id: requestAnimationFrame(run) };
}

/**
 * Events the owner acts on, or that end a turn, skip the batching timer so
 * an approval, a question or a finished run never waits on the background
 * cadence. The caller (`enqueueHarnessEvent` in app/App.tsx) applies the
 * session's queued output first, preserving that session's ordering.
 */
export function deliversImmediately(event: HarnessEvent): boolean {
  return (
    event.type === "approval.requested" ||
    event.type === "approval.resolved" ||
    event.type === "question.asked" ||
    event.type === "question.updated" ||
    event.type === "question.resolved" ||
    event.type === "session.ended" ||
    event.type === "session.error" ||
    event.type === "usage.limited"
  );
}
