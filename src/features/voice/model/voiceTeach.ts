// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { isNonSpeech } from "./voiceSegmenter";
import { spokenSend } from "./dictation";
import { MAX_PERSONAL_PHRASES } from "./personalPhrases";
import {
  CONFIRMED_ONLY,
  builtinCommandOf,
  builtinPhrases,
  normalisePhrase,
  type PersonalPhrases,
  type VoiceCommand,
} from "./voiceCommands";

/*
 * Teach your voice (Settings › Voice): the owner says one command three times,
 * the speech model hears each take exactly as it hears a real command
 * (dictation.ts, command mode, the same word hint), and what it wrote becomes
 * one of that owner's personal phrases for the command. This file decides, per
 * take, whether what was heard may be kept; the popup (ui/TeachVoiceModal.tsx)
 * only shows it. Nothing here touches audio or storage.
 */

export const TOO_LONG_MESSAGE = "That was too long, say just the word.";
/** Takes asked for per command. */
export const TAKES = 3;
/** A taught phrase is a whole short utterance: longer is a sentence, which is the agent's. */
const MAX_WORDS = 4;
const MIN_LETTERS = 3;

/*
 * Words that fill ordinary speech. A command that fires on one would fire all
 * day, so a take that comes back as nothing but these is refused. A phrase made
 * only of these words counts too ("okay okay", "yes please").
 */
const COMMON_WORDS = new Set(
  `the a an and or but so if of to in on at for with by from as is are was were be been am it its this that these those
   i me my we us our you your he him his she her they them their what when where which who whom how why
   yes yeah yep yup no nope not ok okay alright all right sure fine good great cool nice well now then there here just
   like um uh er hmm mm mmm oh ah huh hey hi hello please thanks thank sorry again more one two do did does done can
   could would should will shall may might have has had get got let lets go going know see look want need think say
   said tell ask dont cant wont`.split(/\s+/),
);
/** Whole phrases a speech model writes for silence or noise. */
const NOISE_PHRASES = new Set([
  "thanks for watching",
  "thank you for watching",
  "thank you very much",
  "subtitles by",
  "see you next time",
]);

export function tooCommon(phrase: string): boolean {
  if (NOISE_PHRASES.has(phrase)) return true;
  const words = phrase.split(" ");
  return words.every((word) => COMMON_WORDS.has(word));
}

export type Verdict =
  /** Nothing usable was heard: silence, a caption like [BLANK_AUDIO], or punctuation. */
  | { kind: "empty" }
  /** It is a phrase the command already has built in. Good; nothing to keep. */
  | { kind: "builtin"; heard: string }
  /** The owner already taught this phrase. Good; nothing to keep. */
  | { kind: "known"; heard: string }
  /** It is another command's phrase (built in, or taught): refused. */
  | { kind: "clash"; heard: string; with: VoiceCommand; taught: boolean }
  /** It is a send word: said aloud it sends the message. */
  | { kind: "send"; heard: string }
  /** Too ordinary in speech to be a command. */
  | { kind: "common"; heard: string }
  /** Too long or too short to be a command phrase. */
  | { kind: "shape"; heard: string }
  /** This command has as many taught phrases as it may keep. */
  | { kind: "full"; heard: string }
  /** A phrase worth keeping; `confirm` is true when the owner must confirm it first (approve, deny). */
  | { kind: "new"; heard: string; confirm: boolean };

/** What to do with one take's text, as the speech model wrote it. */
export function judgeTake(command: VoiceCommand, text: string, personal: PersonalPhrases): Verdict {
  const heard = normalisePhrase(text);
  if (isNonSpeech(text) || !heard) return { kind: "empty" };
  if (builtinPhrases(command).includes(heard)) return { kind: "builtin", heard };
  if (personal[command]?.some((entry) => normalisePhrase(entry.phrase) === heard)) return { kind: "known", heard };
  const builtin = builtinCommandOf(heard);
  if (builtin && builtin !== command) return { kind: "clash", heard, with: builtin, taught: false };
  for (const [other, entries] of Object.entries(personal) as [VoiceCommand, NonNullable<PersonalPhrases[VoiceCommand]>][]) {
    if (other !== command && entries.some((entry) => normalisePhrase(entry.phrase) === heard)) {
      return { kind: "clash", heard, with: other, taught: true };
    }
  }
  const spoken = spokenSend(heard);
  if (spoken.send) return { kind: "send", heard };
  if (tooCommon(heard)) return { kind: "common", heard };
  const words = heard.split(" ").length;
  if (words > MAX_WORDS || heard.replace(/[^\p{L}]/gu, "").length < MIN_LETTERS) return { kind: "shape", heard };
  if ((personal[command]?.length ?? 0) >= MAX_PERSONAL_PHRASES) return { kind: "full", heard };
  return { kind: "new", heard, confirm: CONFIRMED_ONLY.includes(command) };
}

/** The line shown under a take for a verdict. */
export function verdictMessage(verdict: Verdict, command: VoiceCommand): string {
  switch (verdict.kind) {
    case "empty":
      return "Nothing came through. Try again, a little closer to the microphone.";
    case "builtin":
      return `Heard “${verdict.heard}”. That already works.`;
    case "known":
      return `Heard “${verdict.heard}”. You taught that already.`;
    case "clash":
      return `Heard “${verdict.heard}”, which is already ${verdict.taught ? "your phrase" : "a phrase"} for ${verdict.with}. Say a different word for ${command}.`;
    case "send":
      return `Heard “${verdict.heard}”, which sends your message. Say a different word for ${command}.`;
    case "common":
      return `Heard “${verdict.heard}”, which is too common in ordinary speech to be a command. Say a different word.`;
    case "shape":
      return `Heard “${verdict.heard}”. A command is a short phrase of one to ${MAX_WORDS} words, so say it alone.`;
    case "full":
      return `Heard “${verdict.heard}”, but ${command} already has ${MAX_PERSONAL_PHRASES} of your phrases. Clear them to teach new ones.`;
    case "new":
      return verdict.confirm
        ? `Heard “${verdict.heard}”. Confirm below to let it mean ${command}.`
        : `Heard “${verdict.heard}”. Saved as a way to say ${command}.`;
  }
}

export type TakeStatus =
  | "waiting" // not heard yet
  | "retry" // heard something refused or empty; say it again
  | "confirm" // a phrase for approve or deny waits for the owner's confirm
  | "good" // understood as a phrase the command already has
  | "saved" // kept as a personal phrase
  | "declined" // the owner would not confirm it
  | "skipped";

export interface Take {
  status: TakeStatus;
  message: string;
  /** What the model wrote, normalised; "" until something was heard. */
  heard: string;
}

export interface TeachState {
  command: VoiceCommand;
  takes: Take[];
}

export function startTeach(command: VoiceCommand): TeachState {
  return { command, takes: Array.from({ length: TAKES }, () => ({ status: "waiting", message: "", heard: "" })) };
}

/** The take being recorded: the first still waiting for a good hearing. null when all are settled, or one awaits confirm. */
export function activeTake(state: TeachState): number | null {
  if (state.takes.some((take) => take.status === "confirm")) return null;
  const at = state.takes.findIndex((take) => take.status === "waiting" || take.status === "retry");
  return at < 0 ? null : at;
}

export const awaitingConfirm = (state: TeachState): number | null => {
  const at = state.takes.findIndex((take) => take.status === "confirm");
  return at < 0 ? null : at;
};

export interface Outcome {
  state: TeachState;
  /** A phrase to keep now (`addPersonalPhrase`); never one for approve or deny, which `confirm` returns. */
  save: string | null;
}

function setTake(state: TeachState, at: number, take: Take): TeachState {
  return { ...state, takes: state.takes.map((old, i) => (i === at ? take : old)) };
}

/** The speech model wrote `text` for the take being recorded. */
export function hear(state: TeachState, text: string, personal: PersonalPhrases): Outcome {
  const at = activeTake(state);
  if (at === null) return { state, save: null };
  const verdict = judgeTake(state.command, text, personal);
  const message = verdictMessage(verdict, state.command);
  const heard = verdict.kind === "empty" ? "" : verdict.heard;
  switch (verdict.kind) {
    case "builtin":
    case "known":
      return { state: setTake(state, at, { status: "good", message, heard }), save: null };
    case "new":
      return verdict.confirm
        ? { state: setTake(state, at, { status: "confirm", message, heard }), save: null }
        : { state: setTake(state, at, { status: "saved", message, heard }), save: verdict.heard };
    default:
      return { state: setTake(state, at, { status: "retry", message, heard }), save: null };
  }
}

/** The owner's answer to the confirm for approve or deny: yes keeps the phrase. */
export function answerConfirm(state: TeachState, yes: boolean): Outcome {
  const at = awaitingConfirm(state);
  if (at === null) return { state, save: null };
  const take = state.takes[at];
  if (!yes) {
    return { state: setTake(state, at, { ...take, status: "declined", message: `Not kept: “${take.heard}” will not mean ${state.command}.` }), save: null };
  }
  return {
    state: setTake(state, at, { ...take, status: "saved", message: `Kept “${take.heard}” as a way to say ${state.command}.` }),
    save: take.heard,
  };
}

/** `phrase` could not be written to this device's storage: its take says so instead of "Saved". */
export function keepFailed(state: TeachState, phrase: string): TeachState {
  return {
    ...state,
    takes: state.takes.map((take) =>
      take.status === "saved" && take.heard === phrase
        ? { ...take, status: "declined", message: `Couldn't keep “${phrase}”: this device's storage is not available.` }
        : take,
    ),
  };
}

/** The take being recorded came out as more speaking than a command (dictation.ts `onTooLong`): it is asked for again, at once. */
export function tooLong(state: TeachState): TeachState {
  const at = activeTake(state);
  return at === null ? state : setTake(state, at, { status: "retry", message: TOO_LONG_MESSAGE, heard: "" });
}

/** Skips the take being recorded. */
export function skipTake(state: TeachState): TeachState {
  const at = activeTake(state) ?? awaitingConfirm(state);
  return at === null ? state : setTake(state, at, { status: "skipped", message: "Skipped.", heard: "" });
}

/** Takes take `at` again. A phrase already kept stays kept; only the take is reopened. */
export function redoTake(state: TeachState, at: number): TeachState {
  if (!state.takes[at]) return state;
  return setTake(state, at, { status: "waiting", message: "", heard: "" });
}

/** All three takes are settled. */
export const teachFinished = (state: TeachState): boolean => activeTake(state) === null && awaitingConfirm(state) === null;

/** Takes that were understood or kept. */
export const goodTakes = (state: TeachState): number =>
  state.takes.filter((take) => take.status === "good" || take.status === "saved").length;
