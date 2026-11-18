// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { HarnessEvent } from "../../../integrations/harness/core/types";
import type { HarnessId } from "./session";

/*
 * When a session's agent is given the project's memory (`sessionMemory.ts`,
 * the `<incord_memory>` block): when it starts in this run of Watchman, again
 * after a switch to another agent, and again after its context is compacted,
 * since a compaction summarises the conversation and the block with it.
 *
 * Owned by App.tsx: its turn (`submitSession`) asks `needs` and marks, and its
 * event queue (`enqueueHarnessEvent`) passes every harness event to `observe`.
 * Every provider marks a compaction the same way, `{type: "context",
 * compacted: true}` (claude.ts, codex.ts, grok.ts, opencode.ts, piFamily.ts),
 * whether the owner asked for it (`/compact`) or the agent did it on its own.
 */
export class MemoryPriming {
  /** Per session, the agent last given the memory. */
  private readonly primed = new Map<string, HarnessId>();

  /** Whether the session's agent should be given the memory on this turn. */
  needs(sessionId: string, harness: HarnessId): boolean {
    return this.primed.get(sessionId) !== harness;
  }

  /** The session's agent has the memory, or its turn carries it another way (a plan). */
  mark(sessionId: string, harness: HarnessId): void {
    this.primed.set(sessionId, harness);
  }

  /**
   * Give it again on the next turn: the read failed or was overtaken by a
   * newer turn, so the agent never got it.
   */
  forget(sessionId: string): void {
    this.primed.delete(sessionId);
  }

  /** A compaction drops what the agent was given; the next turn gives it again. */
  observe(sessionId: string, event: HarnessEvent): void {
    if (event.type === "context" && event.compacted) this.primed.delete(sessionId);
  }
}
