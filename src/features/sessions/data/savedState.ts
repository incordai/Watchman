import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, list, record } from "../../memory/model/memoryEngine";
import type { SavedState } from "../model/closeSession";
import type { Session } from "../model/session";
import { engineCapturesSession, SESSION_ID_PREFIX } from "../model/sessionMemory";
import { saveSessionToMemory } from "../model/sessionSaver";

/*
 * IS THIS CHAT SAFELY IN MEMORY? (the owner, 2026-11-04): the X shows only on a
 * chat whose memory is saved, and removes only Watchman's own copy. The engine
 * answers through `ENGINE_API.memory.sessionSavedState`, a route that is not
 * built yet: until it answers, every chat is "not saved" and no X shows. It is
 * a POST that reads (the body names the chat), carries no `user_id`, and
 * changes nothing in memory or in Claude's files.
 *
 * A chat memory cannot read from a file (every agent but Claude on its default
 * account) is sent by Watchman first (`sessionSaver.ts`), then asked about. Any
 * failure, an answer that is not clear, or a timeout is "not saved".
 */

/** How long the engine may take to answer; a stalled engine is "not saved". */
export const SAVED_STATE_TIMEOUT_MS = 15_000;

const CLAUDE_FILE = new Set(["present", "cleaned", "missing"]);

/** The request body: this chat's own ids only (never the ids a memory link names, which can belong to other chats). */
export function savedStateRequest(session: Pick<Session, "id" | "harness" | "providerSessionId">) {
  const own = session.providerSessionId ? [session.providerSessionId] : [];
  return {
    sessions: [
      {
        id: session.id,
        engine_ids: [`${SESSION_ID_PREFIX}${session.id}`, ...own],
        transcript_ids: session.harness === "claude" ? own : [],
      },
    ],
  };
}

function notSaved(reason: string): SavedState {
  return { saved: false, reason };
}

/** The engine's answer for one chat; anything unclear is "not saved". */
export function parseSavedState(body: unknown, sessionId: string): SavedState {
  const entry = list(record(body).sessions)
    .map(record)
    .find((candidate) => candidate.id === sessionId);
  if (!entry || typeof entry.saved !== "boolean") return notSaved("Memory did not say whether this chat is saved.");
  if (!entry.saved) {
    const said = typeof entry.reason === "string" ? entry.reason.trim() : "";
    return notSaved(said || "Memory has not saved this chat yet.");
  }
  const { messages, tool_records: toolRecords, claude_file: claudeFile } = entry;
  if (
    typeof messages !== "number" ||
    typeof toolRecords !== "number" ||
    typeof claudeFile !== "string" ||
    !CLAUDE_FILE.has(claudeFile)
  ) {
    return notSaved("Memory said this chat is saved but did not say what it holds.");
  }
  return { saved: true, messages, toolRecords, claudeFile: claudeFile as "present" | "cleaned" | "missing" };
}

/**
 * Whether memory holds this chat, and what it holds. Never throws. Sends the
 * chat's unsent blocks first when memory cannot read them from a file.
 */
export async function sessionSavedState(session: Session, timeoutMs: number = SAVED_STATE_TIMEOUT_MS): Promise<SavedState> {
  if (!engineCapturesSession(session)) {
    const sent = await saveSessionToMemory(session);
    if (!sent.saved) return sent;
  }
  try {
    const body = await engineJson(ENGINE_API.memory.sessionSavedState, {
      json: savedStateRequest(session),
      timeoutMs,
    });
    return parseSavedState(body, session.id);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return notSaved(`Memory could not be reached to confirm this chat is saved (${detail}).`);
  }
}
