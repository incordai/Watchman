// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Session } from "../../features/sessions/model/session";
import { shouldPersistSession } from "../../features/sessions/data/sessionStore";

/**
 * How often a chat whose turn is running is saved. A turn can run for half an hour; the
 * save used to wait for it to end (or for the chat to be parked), so a crash, a quit or a
 * reader of the saved row saw the chat as it was when the turn began: in a live chat the
 * row was 27 minutes behind and held none of the turn's later tool calls. Each save is
 * skipped when nothing changed (`persistFingerprint`), so an idle wait costs nothing.
 */
export const BUSY_PERSIST_MS = 10_000;

/**
 * The chats to save on a timer while their turn runs. A timer and not the debounce after a
 * change: a stream changes the chat many times a second, and a debounce that restarts on
 * every change never fires until the stream pauses.
 */
export function busySessionsToSave(sessions: Iterable<Session>): Session[] {
  return [...sessions].filter(
    (session) => session.busy === true && shouldPersistSession(session),
  );
}
