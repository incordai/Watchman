// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { isOwnEcho, matchVoiceCommand, normalisePhrase, type PersonalPhrases } from "./voiceCommands";

/**
 * What becomes of a phrase heard while the voice speaks, or in the moments after (the owner, 2026-11-18: the AI's own
 * spoken reply was written into the text input, "it should never do it"). Nothing heard then is typed: a misheard
 * echo is not the voice's words, so no likeness test can tell it from the owner. In hands-free a voice command still
 * goes through (the owner stops or steers the voice over it), unless the voice is saying that very command now.
 * `"command"`: hand it to the command router; `"drop"`: nothing is typed or sent.
 */
export function heardOverTheVoice(
  text: string,
  handsFree: boolean,
  sayingNow: string,
  personal: PersonalPhrases = {},
): "command" | "drop" {
  if (!handsFree || isOwnEcho(text, sayingNow)) return "drop";
  return matchVoiceCommand(text, personal) ? "command" : "drop";
}

/*
 * What hands-free drops instead of typing (the owner, 2026-11-11): the voice's own words
 * heard back through the microphone, and a scrap of noise the speech model wrote a filler
 * word for. Hands-free keeps listening while the voice speaks, so the owner can talk over
 * it; these two keep the room out of the chat box.
 */

/** A phrase this share of whose words the voice said lately is the voice heard back. */
export const ECHO_SHARE = 0.7;
/** Fewer words than this are judged by `ECHO_SHORT`, not by share. */
const ECHO_MIN_WORDS = 2;

const words = (text: string) => normalisePhrase(text).split(/\s+/).filter(Boolean);

/**
 * Whether `heard` is the voice coming back: at least `ECHO_MIN_WORDS` words and
 * `ECHO_SHARE` of them among what the voice said lately (`said`: speech.ts
 * `saidRecently`), or a phrase of fewer words that is wholly among the words being said
 * now (`sayingNow`: speech.ts `wordsBeingSaid`). Called by `ui/VoiceButton.tsx` for every
 * phrase hands-free hears. Sibling: voiceCommands.ts `isOwnEcho`, the same for a command.
 */
export function isVoiceEcho(heard: string, said: string, sayingNow: string): boolean {
  const spoken = words(heard);
  if (spoken.length === 0) return false;
  if (spoken.length < ECHO_MIN_WORDS) {
    const now = new Set(words(sayingNow));
    return spoken.every((w) => now.has(w));
  }
  const pool = new Set(words(said));
  if (pool.size === 0) return false;
  const found = spoken.filter((w) => pool.has(w)).length;
  return found / spoken.length >= ECHO_SHARE;
}

/** Words a speech model writes for a breath, a laugh or a noise in the room. Not "yes" or "no": those are answers. */
const FILLERS = new Set(["uh", "um", "uhm", "umm", "hmm", "hm", "mm", "mmm", "mhm", "ah", "ahh", "oh", "ha", "haha", "yeah", "yah", "ya"]);
/** A phrase of more words than this is a sentence, whatever it is made of. */
const FILLER_MAX_WORDS = 2;

/**
 * Whether `text` is only filler words, and short: noise the model put a word to ("yeah",
 * "ha", "hmm"), never the owner's message. "yeah go ahead and fix it" is kept. Called by
 * dictation.ts `Dictation.enqueue`.
 */
export function isFillerOnly(text: string): boolean {
  const spoken = words(text);
  return spoken.length > 0 && spoken.length <= FILLER_MAX_WORDS && spoken.every((w) => FILLERS.has(w));
}
