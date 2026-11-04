import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, record } from "../../memory/model/memoryEngine";
import type { MemorySaved } from "./closeSession";
import { engineCapturesSession, SESSION_ID_PREFIX } from "./sessionMemory";
import type { Block, Session } from "./session";

/*
 * WATCHMAN SAVES ITS OWN CHATS TO MEMORY (the owner, 2026-11-04), for every
 * agent that does not already write its own memory. A save that depended on an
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
 * A Claude chat on the default account is not saved here and not gated
 * (`engineCapturesSession`): memory reads Claude's own file, which stays until
 * it has, so Watchman's copy is free to go and the X asks the engine nothing.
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

export type SessionSave = MemorySaved | { saved: true; sent: number };

function saveRequest(session: Session, convId: string, blocks: readonly Block[], at: number) {
  const place = session.memoryLink ? { space: session.memoryLink.project } : { cwd: session.cwd };
  return {
    conv_id: convId,
    ...place,
    messages: blocks.map((block) => ({
      role: block.role,
      content: block.text,
      client_msg_id: `${convId}:${block.id}`,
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
  for (let from = 0; from < pending.length; from += SAVE_CHUNK) {
    const chunk = pending.slice(from, from + SAVE_CHUNK);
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
    for (const block of chunk) sent.add(block.id);
    count += chunk.length;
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
    // Claude on its default account: memory reads Claude's own file (a separate
    // engine job), and that file stays until it has. No engine call, no gate.
    if (engineCapturesSession(session)) return { saved: true, sent: 0 };
    // Orchestration workers and inbox asks are not saved as chats of their own.
    if (session.inboxAsk || session.orchestrationLeadId) return { saved: true, sent: 0 };
    if (session.olderBlocks) {
      return { saved: false, reason: "Only part of this chat is loaded here, so all of it cannot be saved yet." };
    }
    return send(session, timeoutMs);
  };
  const queued = (queues.get(session.id) ?? Promise.resolve()).then(run, run);
  queues.set(session.id, queued);
  return queued;
}
