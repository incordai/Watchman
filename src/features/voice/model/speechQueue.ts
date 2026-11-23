// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { isVoiceModeOpen } from "./notificationSpeech";
import { speak, speechInterrupts } from "./speech";
import { loadVoicePreferences } from "./voicePreferences";

/*
 * Everything voice mode says goes through one line, so two things never talk
 * over each other. What is playing always finishes; after it, the lowest rank
 * first and, within a rank, the order it came:
 *
 *   approval  an approval to answer, a spoken command's confirmation;
 *   btw       the answer from chat mode's side thread: the owner is waiting;
 *   main      the main agent's sentences, and finished replies;
 *   progress  working and idle lines, the first thing to give way.
 *
 * The owner stopping speech (speech.ts `stopSpeaking`: a tap, a command, a new
 * message) drops what was waiting. While the owner is talking nothing starts:
 * starting speech closes their microphone, which cut them off mid-sentence and
 * cancelled the message waiting to be sent.
 */

export const SPEECH_RANK = { approval: 0, btw: 1, main: 2, progress: 3 } as const;
export type SpeechRank = (typeof SPEECH_RANK)[keyof typeof SPEECH_RANK];

type Entry = {
  rank: SpeechRank;
  seq: number;
  /** The interrupt count when it was added: another count means it was dropped. */
  mark: number;
  words?: string;
  run?: () => Promise<void>;
  done: () => void;
};

export function createSpeechQueue(options: {
  /** Says words to their end; resolves when said or stopped. `rank` is the line they belong to. */
  say: (words: string, rank: SpeechRank) => Promise<void>;
  /** The owner is talking: nothing starts now. */
  blocked: () => boolean;
  /** How many times speech was stopped (speech.ts `speechInterrupts`). */
  interrupts: () => number;
}) {
  let pending: Entry[] = [];
  let running = false;
  let seq = 0;

  const add = (rank: SpeechRank, item: { words?: string; run?: () => Promise<void> }) =>
    new Promise<void>((resolve) => {
      pending.push({ rank, seq: seq++, mark: options.interrupts(), ...item, done: resolve });
      pump();
    });

  /** The next to go, and any words of the same rank right after it: said together, the engine readies each ahead. */
  const take = (): Entry[] => {
    if (pending.length === 0) return [];
    const now = options.interrupts();
    const live = pending.filter((entry) => entry.mark === now);
    for (const entry of pending) if (entry.mark !== now) entry.done();
    pending = live;
    if (live.length === 0) return [];
    const ordered = [...live].sort((a, b) => a.rank - b.rank || a.seq - b.seq);
    const first = ordered[0]!;
    const batch = [first];
    if (first.words !== undefined) {
      for (const entry of ordered.slice(1)) {
        if (entry.rank !== first.rank || entry.words === undefined) break;
        batch.push(entry);
      }
    }
    pending = live.filter((entry) => !batch.includes(entry));
    return batch;
  };

  const pump = () => {
    if (running || options.blocked()) return;
    const batch = take();
    if (batch.length === 0) return;
    running = true;
    const first = batch[0]!;
    const work = first.run ? first.run() : options.say(batch.map((entry) => entry.words).join(" "), first.rank);
    void work
      .catch(() => undefined)
      .then(() => {
        running = false;
        for (const entry of batch) entry.done();
        pump();
      });
  };

  return {
    /** Words to say in their turn; resolves when said or dropped. */
    say: (rank: SpeechRank, words: string) => add(rank, { words }),
    /** Something longer to run in its turn (a reply with its gesture and lead-in). */
    run: (rank: SpeechRank, run: () => Promise<void>) => add(rank, { run }),
    /** Looks again: the owner stopped talking. */
    pump,
    /** Something is being said or waits to be. */
    busy: () => running || pending.length > 0,
  };
}

/** The longest the owner's talking holds speech back, in case its end is never heard. */
export const OWNER_HOLD_MAX_MS = 30_000;

let ownerSince: number | null = null;

/** Whether the owner is talking now, or has words on the way to being sent. */
export const isOwnerTalking = () => ownerSince !== null && Date.now() - ownerSince < OWNER_HOLD_MAX_MS;

/** The acknowledgement being said: anything queued waits for it to end rather than cut it off. */
let acknowledging: Promise<void> = Promise.resolve();
export function setAcknowledging(line: Promise<void>) {
  acknowledging = line;
}
export const acknowledgementDone = () => acknowledging;

/**
 * Told each sentence of a reply (and of a side answer) as it starts to be said, so the
 * character can gesture by it (readAloud.ts sets this to `gestureForSpoken`). Nothing
 * for the lines that are voice mode's own: a command's confirmation, "all done".
 */
let spokenPart: ((part: string) => void) | null = null;
export function setSpokenPartListener(listener: ((part: string) => void) | null) {
  spokenPart = listener;
}

/** A sentence is starting to be said by something other than voice mode's own line (readAloud.ts, a whole reply). */
export function tellSpokenPart(part: string) {
  spokenPart?.(part);
}

/** The lines whose sentences the character gestures by: the reply, and the side thread's answer. */
const GESTURED_RANKS: readonly SpeechRank[] = [SPEECH_RANK.main, SPEECH_RANK.btw];

/** What each line is, for the log's line about whether it was heard (speech.ts `speech.audio`). */
const RANK_WHAT: Record<SpeechRank, string> = {
  [SPEECH_RANK.approval]: "voice-line",
  [SPEECH_RANK.btw]: "aside",
  [SPEECH_RANK.main]: "reply",
  [SPEECH_RANK.progress]: "progress",
};

/** Words in the owner's chosen reply voice. Voice mode only: this line belongs to it. */
async function sayInVoiceMode(words: string, rank: SpeechRank): Promise<void> {
  await acknowledging;
  if (!isVoiceModeOpen()) return;
  const prefs = loadVoicePreferences();
  const gesture = GESTURED_RANKS.includes(rank) ? spokenPart : null;
  await speak(words, {
    voiceName: prefs.speechVoice || undefined,
    lang: prefs.language || undefined,
    source: prefs.voiceSource,
    engineVoice: prefs.engineVoice,
    onPart: gesture ? (part) => gesture(part) : undefined,
    what: RANK_WHAT[rank],
  });
}

export const speechQueue = createSpeechQueue({
  say: sayInVoiceMode,
  blocked: isOwnerTalking,
  interrupts: () => speechInterrupts(),
});

/** Set by VoiceButton.tsx as the owner starts and ends: a sentence ready meanwhile waits. */
export function setOwnerTalking(talking: boolean) {
  if (talking) {
    if (ownerSince === null) ownerSince = Date.now();
    return;
  }
  if (ownerSince === null) return;
  ownerSince = null;
  speechQueue.pump();
}

/** A line of voice mode's own: a command's confirmation, said next, after what is playing. */
export const sayVoiceLine = (words: string) => speechQueue.say(SPEECH_RANK.approval, words);
