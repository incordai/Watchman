import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, record } from "../../memory/model/memoryEngine";

/*
 * The handoff an agent leaves in Incord memory before its context is cleared
 * (the owner, 2026-10-24: "we run handoff from memory, not from Watchman").
 * Memory keeps it and gives it to the agent's next conversation: the engine's
 * session-start injection reads the project's newest handoff, and so does
 * Watchman's own memory block (`sessionMemory.ts`: a handoff joins its engine
 * session's topic).
 *
 * Wired to: App.tsx's cache-guard timer (`onClearAtExpiry`) asks the agent for
 * the text through `handoffTurn.ts` requestOutgoingHandoff with
 * `memoryHandoffPrompt`, then `saveMemoryHandoff`. The engine side lives in
 * incord-memory-service: api/handoff_api.rs (post_handoff, get_handoff,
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

/** The turn that asks the agent for its handoff; the engine's own sections (`hooks_session.rs` handoff_instruction). */
export function memoryHandoffPrompt(cwd: string): string {
  return `This conversation's context is about to be cleared: its prompt cache expires in a few minutes, and going on after that would re-read all of it at full price. Write the handoff your next conversation will start from. It is saved to Incord memory for you, so do not call tools, run commands or read files.

Start your reply with exactly this line, verbatim:
${memoryHandoffMarker(cwd)}

Then cover, explicitly:
- WHERE THE WORK STANDS: the task in one line, and the state it is actually in.
- DONE AND VERIFIED: what was checked, and with which command or output. Name the evidence, not the intention.
- NOT VERIFIED: anything believed to work but never actually run. Say so plainly.
- STILL OPEN: the next concrete step, and any decision waiting on the owner.
- FILES TOUCHED: paths, with the line numbers that matter.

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
  const since = (input.now ?? Date.now)();
  let landed = false;
  try {
    const text = memoryHandoffText(await input.ask(memoryHandoffPrompt(input.cwd)), input.cwd);
    if (text && input.current()) {
      landed = await (input.save ?? saveMemoryHandoff)({
        cwd: input.cwd,
        text,
        sessionId: input.providerSessionId,
        since,
      });
    }
  } catch (error: unknown) {
    console.warn("The handoff before the cache expired did not reach memory", error);
  }
  if (!input.current()) return "stale";
  if (!landed) return "compact";
  await input.forget();
  return "cleared";
}
