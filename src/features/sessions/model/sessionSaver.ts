// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, record } from "../../memory/model/memoryEngine";
import { isInFullLog } from "./fullLog";
import { SESSION_ID_PREFIX } from "./sessionMemory";
import type { Block, Session } from "./session";

/*
 * WATCHMAN SAVES ITS OWN CHATS TO MEMORY (the owner, 2026-11-04), for every
 * agent that is not yet in the full session log. A save that depended on an
 * agent's own transcript file would not exist when the agent runs through an
 * API, and Watchman can choose what is worth saving.
 *
 * Every block worth saving that was not yet sent goes to the engine's
 * `POST /v1/memory/messages/batch`, 25 at a time, after each finished turn
 * (`saveSessionTurn`) and again, to confirm, before the X closes a chat
 * (`saveSessionToMemory`). A block's `client_msg_id` is `<conv>:<block id>`, so
 * sending one twice stores it once. A chunk the engine did not take is never
 * marked sent, so the next turn, or the X, sends it again.
 *
 * The request carries no `user_id` (the engine answers as this machine's user).
 * It is placed by the chat's project link when it has one (`space`), else by its
 * folder (`cwd`): the engine files it under the project whose folder contains
 * it, else under `personal` (engine `api/ingest.rs` ingest_batch).
 *
 * A chat of an agent in the full log (`fullLog.ts`, Claude today) is not saved
 * here: the desktop sends everything that agent said and was told, from its own
 * log, to the engine's capture route (`src-tauri/src/session_capture.rs`), and
 * the engine does not read the agent's transcript file for it. Posting the
 * text here as well would store the same turns twice, under another
 * conversation. The close check asks the engine whether that capture is
 * complete (`savedState.ts`), so there is nothing to send first.
 */

/** Blocks per request. */
export const SAVE_CHUNK = 25;

/** How long one chunk may take; a stalled engine is "not saved", never a hang. */
export const SAVE_CHUNK_TIMEOUT_MS = 30_000;

/**
 * The engine hooks' own lists (`hooks.rs` `is_meta`, `is_filler`), matched
 * exactly: a command line, a local command, a shell line, or the marker the
 * harness writes when you stop the assistant, is not something the owner said.
 * `<task-notification` is Watchman's own addition: a background task's report
 * is not the owner either.
 */
export function isMeta(text: string): boolean {
  const t = text.trimStart();
  return (
    t.startsWith("<command-") ||
    t.startsWith("<local-command") ||
    t.startsWith("<bash-") ||
    t.startsWith("[Request interrupted by user") ||
    t.startsWith("<task-notification")
  );
}

const FILLER = new Set([
  "ok", "okay", "k", "yes", "y", "yep", "yeah", "no", "n", "continue", "go", "go on", "do it", "next", "sure",
  "thanks", "ty", "done", "same",
]);

/** A message that says nothing on its own (`hooks.rs` `is_filler`): the trimmed text, without trailing `.` or `!`, ASCII-lowercased. */
export function isFiller(text: string): boolean {
  const t = text.trim().replace(/[.!]+$/, "");
  return FILLER.has(t.replace(/[A-Z]/g, (letter) => letter.toLowerCase()));
}

/**
 * Whether a block is worth keeping in memory: what the owner typed (also while
 * the agent worked, `appendSteerUser`) and what the assistant said, in full.
 * Never tool calls, reasoning, approvals, task lists, plans, system rows or
 * handoffs; never a draft not yet sent, an empty text, a reply still streaming,
 * a turn the app wrote on the owner's behalf, or filler and meta turns.
 */
export function worthSaving(block: Block): boolean {
  if (block.role !== "user" && block.role !== "assistant") return false;
  if (block.draft || block.streaming || block.internal) return false;
  if (!block.text.trim()) return false;
  if (block.role === "user") return !isMeta(block.text) && !isFiller(block.text);
  return true;
}

/** The blocks of a chat that are worth saving and not yet sent, in order. */
export function unsentBlocks(session: Pick<Session, "blocks">, sent: ReadonlySet<string>): Block[] {
  return session.blocks.filter((block) => worthSaving(block) && !sent.has(block.id));
}

/** The block ids already accepted by the engine, by session; a restart resends once, and the engine skips what it holds. */
const sentBlocks = new Map<string, Set<string>>();

/** One save at a time per chat, so the turn's save and the X's never send the same chunk at once. */
const queues = new Map<string, Promise<unknown>>();

export type SessionSave = { saved: true; sent: number } | { saved: false; reason: string };

/**
 * The most text one request carries. The engine refuses a body over 4 MB by
 * default (`MEMORY_BODY_LIMIT_KB`, engine `boot.rs`); a refusal would stop the
 * chat being saved for good, so a request stays well under it.
 */
export const SAVE_CHUNK_CHARS = 400_000;

/** A block, or one piece of a block too large for a request, as it is sent. */
type Part = { block: Block; key: string; text: string; last: boolean };

/** A block's pieces: itself, or slices of at most `SAVE_CHUNK_CHARS` (each its own id, so every piece is idempotent). */
function partsOf(block: Block): Part[] {
  if (block.text.length <= SAVE_CHUNK_CHARS) return [{ block, key: block.id, text: block.text, last: true }];
  const count = Math.ceil(block.text.length / SAVE_CHUNK_CHARS);
  return Array.from({ length: count }, (_, index) => ({
    block,
    key: `${block.id}~${index + 1}`,
    text: block.text.slice(index * SAVE_CHUNK_CHARS, (index + 1) * SAVE_CHUNK_CHARS),
    last: index === count - 1,
  }));
}

/** Parts in order, grouped by `SAVE_CHUNK` pieces and `SAVE_CHUNK_CHARS` characters. */
export function chunkParts(blocks: readonly Block[]): Part[][] {
  const chunks: Part[][] = [];
  let chars = 0;
  for (const part of blocks.flatMap(partsOf)) {
    const current = chunks[chunks.length - 1];
    if (!current || current.length >= SAVE_CHUNK || chars + part.text.length > SAVE_CHUNK_CHARS) {
      chunks.push([part]);
      chars = part.text.length;
    } else {
      current.push(part);
      chars += part.text.length;
    }
  }
  return chunks;
}

function saveRequest(session: Session, convId: string, parts: readonly Part[], at: number) {
  const place = session.memoryLink ? { space: session.memoryLink.project } : { cwd: session.cwd };
  return {
    conv_id: convId,
    ...place,
    messages: parts.map(({ block, key, text }) => ({
      role: block.role,
      content: text,
      client_msg_id: `${convId}:${key}`,
      timestamp: Math.floor((block.startedAt ?? block.sentAt ?? at) / 1000),
    })),
  };
}

async function send(session: Session, timeoutMs: number): Promise<{ saved: true; sent: number } | { saved: false; reason: string }> {
  const convId = `${SESSION_ID_PREFIX}${session.id}`;
  const sent = sentBlocks.get(session.id) ?? new Set<string>();
  sentBlocks.set(session.id, sent);
  const pending = unsentBlocks(session, sent);
  const now = Date.now();
  let count = 0;
  for (const chunk of chunkParts(pending)) {
    try {
      const answer = record(
        await engineJson(ENGINE_API.memory.messagesBatch, {
          json: saveRequest(session, convId, chunk, now),
          timeoutMs,
        }),
      );
      // `ingested` counts the turns the engine newly stored; it is absent from
      // anything that is not the engine's own answer to a batch.
      if (typeof answer.ingested !== "number") {
        return { saved: false, reason: "Memory did not answer the save the way it should." };
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return { saved: false, reason: `Memory could not be reached to save this chat (${detail}).` };
    }
    // A block counts as sent once its last piece is accepted; a block cut in
    // pieces is sent again whole after a failure, and its accepted pieces are skipped by the engine.
    for (const part of chunk) {
      if (part.last) {
        sent.add(part.block.id);
        count += 1;
      }
    }
  }
  return { saved: true, sent: count };
}

/**
 * Send every worth-saving block of the chat the engine has not accepted yet.
 * Saved only when every chunk was accepted; a failure, an unreachable engine or
 * a timeout is "not saved" with the reason. Never throws.
 */
export function saveSessionToMemory(session: Session, timeoutMs: number = SAVE_CHUNK_TIMEOUT_MS): Promise<SessionSave> {
  const run = async (): Promise<SessionSave> => {
    // An agent in the full log reaches memory from the desktop's log, not from here.
    // No engine call, no gate.
    if (isInFullLog(session.harness)) return { saved: true, sent: 0 };
    // Inbox asks are one-off UI cards; orchestration workers ARE saved so Memory
    // captures every sub-agent's work under the project.
    if (session.inboxAsk) return { saved: true, sent: 0 };
    if (session.olderBlocks) {
      return { saved: false, reason: "Only part of this chat is loaded here, so all of it cannot be saved yet." };
    }
    return send(session, timeoutMs);
  };
  const queued = (queues.get(session.id) ?? Promise.resolve()).then(run, run);
  queues.set(session.id, queued);
  return queued;
}
