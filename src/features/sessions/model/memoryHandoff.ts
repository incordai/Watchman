// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, record } from "../../memory/model/memoryEngine";
import {
  activeTaskIdForProject,
  formatTaskBlackboardBlock,
  getTask,
} from "../../tasks/model/taskBoard";
import { readSessionMemory, sessionPacketSection, type readSessionPacket } from "./sessionPacket";

/*
 * THE ONE HANDOFF (the owner, 2026-10-24: "ONE system — where the memory
 * engine has an API, Watchman uses it; no duplicate"). Every handoff Watchman
 * makes goes through memory, the same way:
 *
 *   1. the outgoing agent writes it (`memoryHandoffPrompt`, while its cache is
 *      still warm) and Watchman stores it in memory and reads it back
 *      (`writeMemoryHandoff` → `saveMemoryHandoff`);
 *   2. the next agent gets it FROM MEMORY: a fresh thread's first turn carries
 *      THE SESSION'S packet inside its `<incord_memory>` block — its record,
 *      the handoff it wrote and their topics, as the engine renders them
 *      (`freshThreadHandoff`, read by `sessionPacket.ts` readSessionPacket,
 *      GET /v1/memory/session/packet), once — and never the chat window's
 *      text (the owner, 2026-10-25: "engine packet only"). Watchman writes no
 *      brief of its own; the only words it adds are facts it knows (the agent
 *      it continues from, a working copy that moved, the owner's own messages
 *      sent after the switch that no agent has answered).
 *
 * Writers, all in App.tsx: the submit path's agent switch (`pendingSwitch`,
 * also the usage-limit account switch), `onHandoff` (a new session from a
 * turn), "Compact now" (`onCompactContext`: save first, then compact) and the
 * cache guard's clear (`onClearAtExpiry` → `clearAtExpiry`). Readers: the
 * submit path, for a thread whose last handoff divider is pending
 * (`handoff.ts` pendingHandoff: a switch, a worktree that moved, a clear) or a
 * session opened with a handoff card. The engine's session-start injection
 * reads the same handoff for Claude Code on its own.
 *
 * The engine side lives in
 * Inmem: api/handoff_api.rs (post_handoff, get_handoff,
 * is_handoff_text); the marker is session_handoff.rs handoff_marker over
 * hooks.rs space_from_cwd; the sections and the floor are hooks_session.rs
 * handoff_instruction and HANDOFF_MIN_CHARS. Sibling writers of the same
 * handoff: the engine's Stop hook after a compaction, and its SessionEnd hook
 * (cli/hook_session_end.rs).
 */

/** Below this the engine calls a handoff too thin (`hooks_session.rs` HANDOFF_MIN_CHARS). */
export const MEMORY_HANDOFF_MIN_CHARS = 400;

/** The folder's own name, as the engine names a space (`hooks.rs` space_from_cwd). */
export function memorySpace(cwd: string): string {
  const trimmed = cwd.trim().replace(/[\\/]+$/, "");
  const leaf = trimmed.split(/[\\/]/).filter(Boolean).pop() ?? trimmed;
  // A bare drive root has no folder name: the engine keeps the encoded path.
  if (!leaf || leaf.endsWith(":")) return trimmed.replace(/[:\\/]/g, "-");
  return leaf;
}

/** The line a handoff must open with, or the next session never finds it (`session_handoff.rs` handoff_marker). */
export function memoryHandoffMarker(cwd: string): string {
  return `[handoff project=${memorySpace(cwd).trim()}]`;
}

/** Why the handoff is asked for now, the first thing the agent reads (`memoryHandoffPrompt`). */
export type MemoryHandoffOccasion = "clear" | "switch" | "session" | "compact";

const OCCASION: Record<MemoryHandoffOccasion, string> = {
  clear:
    "This conversation's context is about to be cleared: its prompt cache expires in a few minutes, and going on after that would re-read all of it at full price. Write the handoff your next conversation will start from.",
  switch: "The owner is moving this work to another agent, which starts from your handoff. Write that handoff.",
  session: "The owner is continuing this work in a new session with another agent, which starts from your handoff. Write that handoff.",
  compact: "This conversation is about to be compacted. Write the handoff the work continues from first.",
};

/** The turn that asks the agent for its handoff; the engine's own sections (`hooks_session.rs` handoff_instruction). */
export function memoryHandoffPrompt(cwd: string, occasion: MemoryHandoffOccasion = "clear"): string {
  return `${OCCASION[occasion]} It is saved to Incord memory for you, so do not call tools, run commands or read files.

Start your reply with exactly this line, verbatim:
${memoryHandoffMarker(cwd)}

Then cover, explicitly:
- WHERE THE WORK STANDS: the task in one line, and the state it is actually in.
- DONE AND VERIFIED: what was checked, and with which command or output. Name the evidence, not the intention.
- NOT VERIFIED: anything believed to work but never actually run. Say so plainly.
- STILL OPEN: the next concrete step, and any decision waiting on the owner.
- FILES TOUCHED: paths, with the line numbers that matter.
- TOPICS: open the part about each subject with its own line \`Topic: <the subject, in a few words>\`: memory files the handoff under every topic it names, and never guesses.

Write it from this conversation only, and reply with the handoff and nothing else.`;
}

/**
 * The agent's reply as a handoff memory can find: from its marker on (a line
 * said before it would hide the marker from the reader), or null when it has
 * no marker or is too thin to start from.
 */
export function memoryHandoffText(reply: string, cwd: string): string | null {
  const marker = memoryHandoffMarker(cwd);
  const at = reply.toLowerCase().indexOf(marker.toLowerCase());
  if (at < 0) return null;
  const text = reply.slice(at).trim();
  return [...text].length >= MEMORY_HANDOFF_MIN_CHARS ? text : null;
}

/** Whether a `GET /v1/memory/handoff` answer is `text`, stored at or after `since` (epoch ms). */
export function memoryHandoffLanded(body: unknown, text: string, since: number): boolean {
  const handoff = record(record(body).handoff);
  return (
    typeof handoff.at === "number" &&
    handoff.at >= Math.floor(since / 1000) &&
    typeof handoff.text === "string" &&
    handoff.text.trim() === text.trim()
  );
}

/**
 * Stores `text` as the newest handoff of the project `cwd` belongs to, then
 * reads it back: true only when memory now gives that handoff to the next
 * session. Throws when the engine cannot be reached.
 */
export async function saveMemoryHandoff(input: {
  cwd: string;
  text: string;
  sessionId?: string;
  since: number;
}): Promise<boolean> {
  const saved = record(
    await engineJson(ENGINE_API.memory.handoffSave, {
      json: { cwd: input.cwd, text: input.text, ...(input.sessionId ? { session_id: input.sessionId } : {}) },
    }),
  );
  if (saved.kept !== true) return false;
  return memoryHandoffLanded(await engineJson(ENGINE_API.memory.handoff(input.cwd)), input.text, input.since);
}

/**
 * The handoff and clear before a cache expires, in the only safe order: ask
 * the agent for its handoff, store it in memory, read it back, and only then
 * forget the agent's conversation. "compact" when the handoff did not land
 * (nothing was forgotten, so the caller compacts instead); "stale" when the
 * owner acted on the session meanwhile (`current` turned false), so nothing
 * more is done. Run by App.tsx `onClearAtExpiry`, which passes the agent turn
 * (`handoffTurn.ts` requestOutgoingHandoff) and the forget
 * (`core/registry.ts` forgetHarnessSession for each of the session's agents).
 */
export async function clearAtExpiry(input: {
  cwd: string;
  /** The agent's own session id, which the engine files the handoff under. */
  providerSessionId?: string;
  ask: (prompt: string) => Promise<string>;
  forget: () => Promise<void>;
  current: () => boolean;
  save?: typeof saveMemoryHandoff;
  now?: () => number;
}): Promise<"cleared" | "compact" | "stale"> {
  const written = await writeMemoryHandoff(input);
  if (!written.saved) console.warn("The handoff before the cache expired did not reach memory:", written.reason);
  if (!input.current()) return "stale";
  if (!written.saved) return "compact";
  await input.forget();
  return "cleared";
}

/** Why a handoff did not reach memory, said to the owner as it is. */
export type MemoryHandoffWrite = { saved: true } | { saved: false; reason: string };

/**
 * THE WRITE every handoff shares: ask the outgoing agent for its handoff
 * (`memoryHandoffPrompt`), keep it only from its marker on and above the
 * engine's floor (`memoryHandoffText`), store it in the project `cwd` belongs
 * to and read it back (`saveMemoryHandoff`). `saved` only when memory now
 * gives this handoff to the next session. Never throws: an agent or engine
 * that fails is a `reason`, for the caller to show. `current` false (the owner
 * acted on the session meanwhile) stops before anything is stored.
 *
 * Callers: `clearAtExpiry` above, and App.tsx's agent switch (`submitSession`,
 * `pendingSwitch`), `onHandoff` and `onCompactContext`, each passing the agent
 * turn as `ask` (`handoffTurn.ts` requestOutgoingHandoff).
 */
export async function writeMemoryHandoff(input: {
  cwd: string;
  /** Why it is asked for now; a clear by default (`clearAtExpiry`). */
  occasion?: MemoryHandoffOccasion;
  providerSessionId?: string;
  ask: (prompt: string) => Promise<string>;
  current?: () => boolean;
  save?: typeof saveMemoryHandoff;
  now?: () => number;
}): Promise<MemoryHandoffWrite> {
  const since = (input.now ?? Date.now)();
  const current = input.current ?? (() => true);
  try {
    const text = memoryHandoffText(await input.ask(memoryHandoffPrompt(input.cwd, input.occasion)), input.cwd);
    if (!current()) return { saved: false, reason: "the session moved on before it was stored" };
    if (!text) {
      return {
        saved: false,
        reason: `the agent's reply did not open with ${memoryHandoffMarker(input.cwd)} or was under ${MEMORY_HANDOFF_MIN_CHARS} characters`,
      };
    }
    const landed = await (input.save ?? saveMemoryHandoff)({
      cwd: input.cwd,
      text,
      sessionId: input.providerSessionId,
      since,
    });
    return landed ? { saved: true } : { saved: false, reason: "memory kept a newer handoff or did not give this one back" };
  } catch (error: unknown) {
    return { saved: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Where a fresh thread's handoff goes in its `<incord_memory>` block (`sessionMemory.ts` withSessionMemory). */
export const FRESH_THREAD_HANDOFF_HEADING = "## The session this work continues from";

/**
 * The part of a fresh thread's `<incord_memory>` block that hands it the work:
 * the session's packet as the engine renders it (`sessionPacket.ts`
 * sessionPacketSection), under the facts Watchman knows itself and no summary
 * of its own. `from` is the agent the work comes from (a switch), `note` a
 * plain fact about the thread (the working copy moved), `earlier` the owner's
 * own messages sent after the switch that no agent has answered yet — the only
 * messages it carries; the chat window's text never.
 */
export function freshThreadHandoffSection(input: {
  /** The session's memory, or why it could not be read (`sessionPacket.ts` readSessionMemory). */
  memory: Parameters<typeof sessionPacketSection>[0];
  from?: string;
  note?: string;
  earlier?: string[];
  taskBlackboard?: string;
}): string {
  const earlier = (input.earlier ?? []).map((text) => text.trim()).filter(Boolean);
  return [
    FRESH_THREAD_HANDOFF_HEADING,
    input.from
      ? `You continue this session's work from ${input.from}, which the owner switched away from. It is the same work, not a new task.`
      : "",
    input.note?.trim() ?? "",
    sessionPacketSection(input.memory),
    input.taskBlackboard?.trim() ?? "",
    earlier.length ? `The owner also sent, after the switch and before this message:\n${earlier.join("\n\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * The session memory a fresh thread's first turn carries, read from the
 * engine now: by the session's own engine session (`sessionPacket.ts`
 * packetSessionId, passed as `sessionId`), else the folder's. A read that
 * fails still gives the facts and says memory could not be read, with the
 * failure in `problem` for the caller to show the owner.
 */
export async function freshThreadHandoff(input: {
  cwd: string;
  sessionId?: string;
  from?: string;
  note?: string;
  earlier?: string[];
  read?: typeof readSessionPacket;
}): Promise<{ text: string; problem?: string }> {
  const memory = await readSessionMemory(input);
  let taskBlackboard: string | undefined;
  const activeTaskId = activeTaskIdForProject(input.cwd);
  if (activeTaskId) {
    const snapshot = await getTask(input.cwd, activeTaskId);
    if (snapshot) {
      taskBlackboard = formatTaskBlackboardBlock(snapshot);
    }
  }
  return {
    text: freshThreadHandoffSection({ ...input, memory, taskBlackboard }),
    ...(memory.problem ? { problem: memory.problem } : {}),
  };
}
