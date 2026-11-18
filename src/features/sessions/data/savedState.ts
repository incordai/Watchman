// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, list, record } from "../../memory/model/memoryEngine";
import type { SavedState } from "../model/closeSession";
import { MEMORY_LINK_SESSIONS, type Session } from "../model/session";
import { engineIdsOf } from "./engineSessions";
import { isInFullLog } from "../model/fullLog";
import { SESSION_ID_PREFIX } from "../model/sessionMemory";
import { saveSessionToMemory } from "../model/sessionSaver";

/*
 * IS THIS CHAT SAFELY IN MEMORY? (the owner, 2026-11-04): the X shows only on a
 * chat whose memory is saved, and removes only Watchman's own copy. The engine
 * answers through `ENGINE_API.memory.sessionSavedState`, a route that is not
 * built yet: until it answers, every chat is "not saved" and no X shows. It is
 * a POST that reads (the body names the chat), carries no `user_id`, and
 * changes nothing in memory or in Claude's files.
 *
 * A chat of an agent not yet in the full log (`fullLog.ts`) is sent by Watchman
 * first (`sessionSaver.ts`), then asked about. A chat of an agent in the full log
 * reaches the engine from the desktop's log (`src-tauri/src/session_capture.rs`);
 * the engine counts it saved when every one of its agent sessions is accepted to
 * the end and embedded, so it is only asked about, and it names no transcript
 * file (the engine does not read them). Any failure, an answer that is not
 * clear, or a timeout is "not saved".
 */

/** How long the engine may take to answer; a stalled engine is "not saved". */
export const SAVED_STATE_TIMEOUT_MS = 15_000;

const CLAUDE_FILE = new Set(["present", "cleaned", "missing"]);

/**
 * The request body: every id memory knows this chat's work by (`engineIdsOf`:
 * its own, its current agent's, and the ids of the agent sessions it ran under
 * before, `memoryLink.sessions`). A chat resumed under several agent sessions
 * has its earlier messages under the earlier ids, so a check that left them out
 * could answer "saved" for work it never looked at. For a Claude chat the
 * agent ids are also the names of Claude's transcript files, which the engine
 * reads only for a chat Watchman does not log (`transcript_ids`; none for an
 * agent in the full log).
 */
export function savedStateRequest(session: Pick<Session, "id" | "harness" | "providerSessionId" | "memoryLink">) {
  const engineIds = [...new Set(engineIdsOf(session))];
  return {
    sessions: [
      {
        id: session.id,
        engine_ids: engineIds,
        transcript_ids:
          session.harness === "claude" && !isInFullLog(session.harness)
            ? engineIds.filter((id) => !id.startsWith(SESSION_ID_PREFIX))
            : [],
      },
    ],
  };
}

/**
 * The link keeps only the newest `MEMORY_LINK_SESSIONS` agent session ids and
 * drops the oldest as it grows. A chat at the cap may have dropped some, so
 * memory cannot be checked for all of it: "not saved" is the only safe answer.
 */
function ranUnderTooManyAgentSessions(session: Pick<Session, "memoryLink">): boolean {
  return (session.memoryLink?.sessions.length ?? 0) >= MEMORY_LINK_SESSIONS;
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
  // A field left out is not applicable (a chat kept from Watchman's own log has no Claude file and
  // may carry no counts); a field that is there but is not what it should be is unclear.
  const wrongType = (value: unknown, type: "number") => value !== undefined && value !== null && typeof value !== type;
  if (
    wrongType(messages, "number") ||
    wrongType(toolRecords, "number") ||
    (claudeFile !== undefined && claudeFile !== null && (typeof claudeFile !== "string" || !CLAUDE_FILE.has(claudeFile)))
  ) {
    return notSaved("Memory said this chat is saved but did not say what it holds.");
  }
  return {
    saved: true,
    ...(typeof messages === "number" ? { messages } : {}),
    ...(typeof toolRecords === "number" ? { toolRecords } : {}),
    ...(typeof claudeFile === "string" ? { claudeFile: claudeFile as "present" | "cleaned" | "missing" } : {}),
  };
}

/**
 * Whether memory holds this chat, and what it holds. Never throws. Sends the
 * chat's unsent blocks first when memory cannot read them from a file.
 */
export async function sessionSavedState(session: Session, timeoutMs: number = SAVED_STATE_TIMEOUT_MS): Promise<SavedState> {
  if (ranUnderTooManyAgentSessions(session)) {
    return notSaved(
      "This chat ran under more agent sessions than Watchman keeps track of, so memory cannot be checked for all of it.",
    );
  }
  if (!isInFullLog(session.harness)) {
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
