// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { clearError, reportError } from "../../notifications/model/errorNotices";
import { voiceModeSessionId } from "./notificationSpeech";
import { notHeard, subscribeSpeechOutcome, type SpeechOutcome, type SpeechResult } from "./speechOutcome";

/*
 * NEVER DROP A REPLY SILENTLY (the owner's Mac, 2026-11-23: a reply allowed by voice mode, the engine timing out 30 s later,
 * and nothing heard nor shown). A reply (or a sentence of one) that could not be heard, through no act of the owner's, is
 * told in the chat ONCE: the reporter the app sets (app/hooks/useHarnessPipeline.ts) puts it in voice mode's session, and
 * with none it shows as a notice. Not told again until a reply is heard: an engine that keeps failing says so once, not at
 * every sentence. Loaded by readAloud.ts.
 */

/** What is told: the session voice mode speaks for (null: the Chat page), the plain line, and the technical why (not shown). */
export type UnspokenNote = { sessionId: string | null; text: string; detail: string };

/** Why, in plain words and nothing technical (the owner, 2026-11-23); the technical detail is in watchman.log's `speech.audio`. */
const WHY: Partial<Record<SpeechResult, string>> = {
  suspended: "the sound could not start on this computer",
  blocked: "this computer did not allow speaking",
  decode_error: "the sound could not be played",
  engine_failed: "the voice could not be made",
  system_error: "the computer's voice failed",
  no_voice: "this computer has no voice to speak with",
};

/** The line told in the chat, e.g. "The reply could not be spoken: the voice took too long." */
export function unspokenLine(result: SpeechResult, detail = ""): string {
  const slow = result === "engine_failed" && /didn't answer within|stopped sending/.test(detail);
  return `The reply could not be spoken: ${slow ? "the voice took too long" : (WHY[result] ?? "the sound could not be played")}.`;
}

const NOTICE_KEY = "voice:unspoken";

/** The notice card: one at a time (one key), in plain words only; the detail stays in the log. */
export function showUnspokenNotice(note: UnspokenNote) {
  reportError(NOTICE_KEY, "A reply wasn't spoken", { say: note.text });
}

let reporter: ((note: UnspokenNote) => void) | null = null;
/** Set by the app to put the line in voice mode's session; null shows it as a notice instead. */
export function setUnspokenReporter(next: typeof reporter) {
  reporter = next;
}

let told = false;

function onOutcome(outcome: SpeechOutcome) {
  if (outcome.what !== "reply") return;
  if (!notHeard(outcome.result)) {
    // A reply heard again: the old note is not repeated, and its card goes.
    if (outcome.result === "played" && told) {
      told = false;
      clearError(NOTICE_KEY);
    }
    return;
  }
  if (told) return;
  told = true;
  const note: UnspokenNote = { sessionId: voiceModeSessionId(), text: unspokenLine(outcome.result, outcome.detail), detail: outcome.detail };
  if (reporter) {
    reporter(note);
    return;
  }
  showUnspokenNotice(note);
}

subscribeSpeechOutcome(onOutcome);

export function resetUnspokenForTests() {
  told = false;
  reporter = null;
}
