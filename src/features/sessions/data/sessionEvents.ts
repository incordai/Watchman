// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";

/*
 * THE FULL LOG OF WHAT AGENTS SAY IN A CHAT lives in the desktop's database
 * (`src-tauri/src/session_events.rs`, table `session_events`). It is written where the
 * agent's output is read, so this window sends it nothing of the stream. What the stream
 * cannot say, such as a hand-off between two agents, is noted from here.
 */

export type SessionEventNote = {
  sessionId: string;
  /** The agent the note is about. */
  agent: string;
  /** That agent's own session id when known. */
  providerSessionId?: string;
  kind: "handoff" | "system" | "error";
  payload: unknown;
};

/**
 * Adds a note to a chat's log. Never throws and never waits on the log's answer: a note is
 * a record, and a turn does not stop for it. A device without the desktop's log (a browser
 * tab) takes nothing.
 */
export function noteSessionEvent(note: SessionEventNote): Promise<void> {
  return Promise.resolve()
    .then(() => invoke("session_events_note", { note }))
    .then(
      () => undefined,
      () => undefined,
    );
}
