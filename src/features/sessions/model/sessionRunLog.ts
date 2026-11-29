// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { isAgentTool } from "../../../integrations/harness/core/preview";
import { engineJson } from "../../memory/model/memoryEngine";
import { SESSION_ID_PREFIX } from "./sessionMemory";
import type { Block, Session } from "./session";

/*
 * THE ONE RECORD OF A RUN, FOR EVERY AGENT WATCHMAN RUNS (the owner, 2026-11-05). An agent running
 * in Watchman is recorded by Watchman; one in another terminal is recorded by the engine's hooks,
 * which stay silent here (`INCORD_RECORDED_BY`, `src-tauri/src/harness.rs`). Both reach the same
 * rule in the engine (`run_log.rs`).
 *
 * A turn's start marks the project (`beginRun`), so what changed on disk is read from the disk by
 * the engine: any agent's edit, a script, the Watchman terminal, with or without git. A turn's end
 * sends what was said and run (`closeRun`), and the engine filters it and removes its temp log.
 *
 * Called from `useSubmitSession.ts`. Never throws and never holds a turn up for long: a record
 * that could not be made is reported in the console, and the turn goes on.
 */

/** How long a turn's start waits for the mark: the engine's own bound is 3 s. */
const BEGIN_TIMEOUT_MS = 5_000;
/** How long a turn's end waits: the engine reads the whole project once more. */
const CLOSE_TIMEOUT_MS = 45_000;
/** The tail of a command's output sent, which is where a runner says whether it failed. */
const OUTPUT_TAIL_CHARS = 4_000;

/** One thing that happened in a run, in the engine's terms (`run_log.rs` `RunEvent`). */
export type RunEvent =
  | { k: "request"; id: string; at: number; text: string }
  | { k: "said"; id: string; at: number; text: string }
  | { k: "decision"; id: string; at: number; question: string; answer: string }
  | { k: "command"; at: number; command: string; failed: boolean; output: string }
  | { k: "read"; file: string }
  | { k: "agent"; at: number; task: string; conv: string };

/** The blocks of the latest turn: from its user block on. A worker's brief is such a block. */
export function blocksOfLastTurn(blocks: readonly Block[]): readonly Block[] {
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    if (blocks[index].role === "user" && !blocks[index].draft) return blocks.slice(index);
  }
  return blocks;
}

/**
 * A turn's blocks as events, in order, in no agent's own terms. Reasoning, task lists and status
 * rows are nobody's words to anybody, so they go; an edit needs nothing here, since the engine
 * reads what changed from the disk. A block still streaming was cut off and is not what was said.
 */
export function runEventsOf(blocks: readonly Block[], now: number): RunEvent[] {
  const events: RunEvent[] = [];
  for (const block of blocksOfLastTurn(blocks)) {
    const at = Math.floor((block.startedAt ?? block.sentAt ?? now) / 1000);
    if (block.role === "user" && !block.draft && block.text.trim()) {
      events.push({ k: "request", id: block.id, at, text: block.text });
    } else if (block.role === "assistant" && !block.streaming && block.text.trim()) {
      events.push({ k: "said", id: block.id, at, text: block.text });
    } else if (block.role === "approval" && block.approval?.decided) {
      events.push({ k: "decision", id: block.id, at, question: block.text, answer: `The owner chose: ${block.approval.decided}` });
    } else if (block.role === "tool" && block.tool) {
      const { tool } = block;
      const preview = tool.preview;
      if (isAgentTool(tool.kind, tool.title)) {
        events.push({ k: "agent", at, task: tool.title ?? "a task", conv: "" });
      } else if (preview?.kind === "shell") {
        events.push({
          k: "command",
          at,
          command: preview.title ?? tool.title ?? "",
          failed: tool.status === "failed",
          output: (preview.output ?? "").slice(-OUTPUT_TAIL_CHARS),
        });
      } else if (preview?.kind === "read" && preview.path) {
        events.push({ k: "read", file: preview.path });
      }
    }
  }
  return events;
}

function conversationOf(session: Pick<Session, "id">): string {
  return `${SESSION_ID_PREFIX}${session.id}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128);
}

/** Mark the project at a turn's start, before the agent can change anything in it. */
export async function beginRun(session: Pick<Session, "id">, cwd: string): Promise<void> {
  try {
    await engineJson(ENGINE_API.memory.runBegin, {
      json: { conv_id: conversationOf(session), cwd },
      timeoutMs: BEGIN_TIMEOUT_MS,
    });
  } catch (error) {
    console.error("Could not mark the project for this turn's record", error);
  }
}

/** Send a finished turn to the record. */
export async function closeRun(session: Pick<Session, "id" | "blocks" | "harness">, now: number = Date.now()): Promise<void> {
  try {
    await engineJson(ENGINE_API.memory.runClose, {
      json: { conv_id: conversationOf(session), harness: session.harness, events: runEventsOf(session.blocks, now) },
      timeoutMs: CLOSE_TIMEOUT_MS,
    });
  } catch (error) {
    console.error("Could not record this turn", error);
  }
}
