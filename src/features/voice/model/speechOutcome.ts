// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * HOW EACH THING SAID ENDED (the owner's Mac, 2026-11-23: a greeting never heard, and no line in watchman.log said whether
 * audio played). speech.ts writes one `speech.audio` line per thing said and tells the listeners here; readAloud.ts says a
 * reply that could not be heard in the chat, once. Kept apart from speech.ts so a test that stands in for the voice still
 * loads the listeners.
 *
 *   played        heard to its end
 *   stopped       the owner or newer speech cut it off
 *   suspended     the audio output would not start, or stopped mid-way
 *   blocked       the system refused its voice (`not-allowed`)
 *   decode_error  a sound that could not be decoded, and no other voice to say it
 *   engine_failed the engine could not make it, and no other voice was to say it
 *   system_error  the system's voice failed
 *   no_voice      this machine has no voice to say it with
 *   empty         nothing left to say once cleaned
 */

export type SpeechResult =
  | "played"
  | "stopped"
  | "suspended"
  | "blocked"
  | "decode_error"
  | "engine_failed"
  | "system_error"
  | "no_voice"
  | "empty";

export type SpeechOutcome = {
  item: number;
  /** What it was: "reply", "voice-line", "acknowledgement", ... (speech.ts `SpeakOptions.what`). */
  what: string;
  source: "engine" | "mediapipe" | "system";
  result: SpeechResult;
  chars: number;
  /** What went wrong on the way, as when the engine failed and the system's voice said it instead. */
  detail: string;
};

/** Ended without being heard, through no act of the owner's. */
export const notHeard = (result: SpeechResult) => result !== "played" && result !== "stopped" && result !== "empty";

const listeners = new Set<(outcome: SpeechOutcome) => void>();

export function subscribeSpeechOutcome(listener: (outcome: SpeechOutcome) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Called by speech.ts as each thing said ends. */
export function tellSpeechOutcome(outcome: SpeechOutcome) {
  for (const listener of listeners) listener(outcome);
}
