// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import * as notificationSpeechMod from "./notificationSpeech";
import { sayableText } from "./speakable";
import * as speechMod from "./speech";
import { loadVoicePreferences } from "./voicePreferences";
import {
  activeVoiceSurface,
  CHAT_VOICE_SCOPE,
  isVoiceScopeVisible,
  isVoiceSurfaceManaged,
  sessionVoiceScope,
  subscribeActiveVoiceSurface,
  type VoiceScope,
} from "./voiceSurface";

/*
 * Everything voice mode says goes through one line, so two things never talk
 * over each other. What is playing always finishes unless the owner stops it or
 * switches pages; after it, the lowest rank first and, within a rank, the order
 * it came:
 *
 *   approval  an approval to answer, a spoken command's confirmation;
 *   btw       the answer from chat mode's side thread: the owner is waiting;
 *   main      the main agent's sentences, and finished replies;
 *   progress  working and idle lines, the first thing to give way.
 *
 * PER-PAGE QUEUEING & PRE-RECORDING:
 * Each entry belongs to a page scope (`chat` or `station:<sessionId>`). Only
 * entries for the currently visible page play aloud. Switching pages immediately
 * suspends active playback (without counting as a manual stop), keeps the
 * remaining audio at the front of the page left behind, and pre-synthesizes
 * hidden pages' queued lines in the background ("ahead" lane) so audio is
 * already recorded and ready the instant the owner returns to that page.
 * Navigating to any other page (Settings, Design, Inbox, etc.) stops speaking.
 */

export const SPEECH_RANK = { approval: 0, btw: 1, main: 2, progress: 3 } as const;
export type SpeechRank = (typeof SPEECH_RANK)[keyof typeof SPEECH_RANK];

export type SpeechLeadIn = (words: string, interrupted: () => boolean) => Promise<string>;

export type SayQueueOptions = {
  /** Which page/session owns these words; defaults to the active voice scope. */
  scope?: VoiceScope;
  /** First sentence of a reply (plays the character's lead-in gesture). */
  opening?: boolean;
  /** Also allowed when "Read replies aloud" is on without hands-free open. */
  allowReadAloud?: boolean;
  /** Re-checked right before speaking (e.g. session closed while summarizing). */
  stillWanted?: () => boolean;
  /** Runs the opening gesture before speaking and returns any remaining words. */
  leadIn?: SpeechLeadIn;
};

export type SayHandlerOptions = {
  scope: VoiceScope;
  opening?: boolean;
  allowReadAloud?: boolean;
  stillWanted?: () => boolean;
  leadIn?: SpeechLeadIn;
  prepared?: AudioBuffer | null;
  interrupted: () => boolean;
  onSuspend: (remaining: string, preparedBuffer?: AudioBuffer | null) => void;
};

type Entry = {
  rank: SpeechRank;
  seq: number;
  scope: VoiceScope;
  /** Interrupt generation snapshot for this entry's scope when it was added. */
  mark: number;
  words?: string;
  opening?: boolean;
  allowReadAloud?: boolean;
  stillWanted?: () => boolean;
  leadIn?: SpeechLeadIn;
  /** Audio pre-synthesized in the background while this scope was hidden. */
  prepared?: Promise<AudioBuffer | null>;
  run?: () => Promise<void>;
  done: () => void;
};

const DEFAULT_MAX_PRERECORDED_PER_SCOPE = 8;

export function createSpeechQueue(options: {
  /** Says words to their end; resolves when said or stopped. `rank` is the line they belong to. */
  say: (words: string, rank: SpeechRank, detail: SayHandlerOptions) => Promise<void>;
  /** The owner is talking: nothing starts now. */
  blocked: () => boolean;
  /** How many times speech was stopped (speech.ts `speechInterrupts`). */
  interrupts: () => number;
  /** Whether a scope's page is currently visible on screen. Defaults to always visible. */
  isVisible?: (scope: VoiceScope) => boolean;
  /** Whether per-page scoping is actively managed (real shell vs isolated tests). */
  isManaged?: () => boolean;
  /** Default scope for callers that do not pass an explicit scope. */
  defaultScope?: () => VoiceScope;
  /** Pre-synthesizes hidden speech in the background so it is ready on return. */
  prepare?: (words: string) => Promise<AudioBuffer | null>;
  /** Upper bound on concurrent pre-recorded audio buffers per hidden scope. */
  maxPrerecordedPerScope?: number;
}) {
  const isVisible = options.isVisible ?? (() => true);
  const isManaged = options.isManaged ?? (() => false);
  const defaultScope = options.defaultScope ?? (() => CHAT_VOICE_SCOPE);
  const maxPrerecorded = options.maxPrerecordedPerScope ?? DEFAULT_MAX_PRERECORDED_PER_SCOPE;

  let pending: Entry[] = [];
  let running = false;
  let seq = 0;

  let lastInterrupts: number | null = null;
  let globalInterruptGen = 0;
  const scopeInterruptGen = new Map<VoiceScope, number>();

  const currentMark = (scope: VoiceScope) =>
    isManaged() ? (scopeInterruptGen.get(scope) ?? 0) : globalInterruptGen;

  /**
   * Maps a bump in `speechInterrupts()` to the active scope only when page scoping is
   * managed (so sending a message or tapping Stop on Station does not wipe hidden Chat
   * audio waiting in its queue). When unmanaged (isolated tests), invalidates everything.
   */
  const syncInterrupts = (attributeTo?: VoiceScope | null) => {
    const now = options.interrupts();
    if (lastInterrupts === null) {
      lastInterrupts = now;
      return;
    }
    if (now === lastInterrupts) return;
    lastInterrupts = now;
    if (!isManaged()) {
      globalInterruptGen += 1;
      return;
    }
    const targetScopes = new Set<VoiceScope>();
    const surface = attributeTo !== undefined ? attributeTo : activeVoiceSurface();
    if (surface && surface !== "other") targetScopes.add(surface);
    if (attributeTo === undefined) {
      for (const entry of pending) {
        if (isVisible(entry.scope)) targetScopes.add(entry.scope);
      }
    }
    for (const scope of targetScopes) {
      scopeInterruptGen.set(scope, (scopeInterruptGen.get(scope) ?? 0) + 1);
    }
  };

  const prerecordedInScope = (scope: VoiceScope) =>
    pending.filter((entry) => entry.scope === scope && entry.prepared !== undefined).length;

  const maybePrepareHidden = (entry: Entry) => {
    if (!options.prepare || !entry.words || entry.prepared) return;
    if (isVisible(entry.scope)) return;
    if (prerecordedInScope(entry.scope) >= maxPrerecorded) return;
    entry.prepared = options.prepare(entry.words).catch(() => null);
  };

  const add = (
    rank: SpeechRank,
    item: {
      words?: string;
      run?: () => Promise<void>;
      scope?: VoiceScope;
      opening?: boolean;
      allowReadAloud?: boolean;
      stillWanted?: () => boolean;
      leadIn?: SpeechLeadIn;
    },
  ) =>
    new Promise<void>((resolve) => {
      syncInterrupts();
      const scope = item.scope ?? defaultScope();
      const entry: Entry = {
        rank,
        seq: seq++,
        scope,
        mark: currentMark(scope),
        words: item.words,
        opening: item.opening,
        allowReadAloud: item.allowReadAloud,
        stillWanted: item.stillWanted,
        leadIn: item.leadIn,
        run: item.run,
        done: resolve,
      };
      maybePrepareHidden(entry);
      pending.push(entry);
      pump();
    });

  /** Drop entries whose scope was manually interrupted, then pick the next visible batch. */
  const take = (): Entry[] => {
    if (pending.length === 0) return [];
    syncInterrupts();
    const live: Entry[] = [];
    for (const entry of pending) {
      if (entry.mark !== currentMark(entry.scope)) {
        entry.done();
      } else {
        live.push(entry);
      }
    }
    pending = live;
    const visible = live.filter((entry) => isVisible(entry.scope));
    if (visible.length === 0) return [];
    const ordered = [...visible].sort((a, b) => a.rank - b.rank || a.seq - b.seq);
    const first = ordered[0]!;
    const batch = [first];
    const canBatch =
      first.words !== undefined &&
      first.prepared === undefined &&
      !first.opening &&
      !first.leadIn &&
      !first.stillWanted;
    if (canBatch) {
      for (const entry of ordered.slice(1)) {
        if (
          entry.rank !== first.rank ||
          entry.scope !== first.scope ||
          entry.words === undefined ||
          entry.prepared !== undefined ||
          entry.opening ||
          entry.leadIn ||
          entry.stillWanted
        ) {
          break;
        }
        batch.push(entry);
      }
    }
    pending = live.filter((entry) => !batch.includes(entry));
    return batch;
  };

  const requeueSuspended = (batch: Entry[], remaining: string, preparedBuffer?: AudioBuffer | null) => {
    const first = batch[0]!;
    const clean = remaining.trim();
    if (!clean && !preparedBuffer) {
      for (const entry of batch) entry.done();
      return;
    }
    const requeued: Entry = {
      rank: first.rank,
      seq: first.seq,
      scope: first.scope,
      mark: first.mark,
      words: clean || first.words,
      opening: false,
      allowReadAloud: first.allowReadAloud,
      stillWanted: first.stillWanted,
      prepared: preparedBuffer ? Promise.resolve(preparedBuffer) : undefined,
      done: () => {
        for (const entry of batch) entry.done();
      },
    };
    maybePrepareHidden(requeued);
    pending.push(requeued);
  };

  const pump = () => {
    if (running || options.blocked()) return;
    const batch = take();
    if (batch.length === 0) return;
    running = true;
    const first = batch[0]!;
    let suspended = false;

    const runEntry = async () => {
      if (first.run) {
        await first.run();
        return;
      }
      const words = batch.map((entry) => entry.words).join(" ");
      let preparedBuffer: AudioBuffer | null = null;
      if (first.prepared) {
        preparedBuffer = await first.prepared;
      }
      syncInterrupts();
      if (first.mark !== currentMark(first.scope)) return;
      if (!isVisible(first.scope)) {
        suspended = true;
        requeueSuspended(batch, words, preparedBuffer);
        return;
      }
      await options.say(words, first.rank, {
        scope: first.scope,
        opening: first.opening,
        allowReadAloud: first.allowReadAloud,
        stillWanted: first.stillWanted,
        leadIn: first.leadIn,
        prepared: preparedBuffer,
        interrupted: () => {
          syncInterrupts();
          return first.mark !== currentMark(first.scope);
        },
        onSuspend: (remaining, keptBuffer) => {
          if (suspended) return;
          suspended = true;
          requeueSuspended(batch, remaining, keptBuffer);
        },
      });
    };

    void runEntry()
      .catch(() => undefined)
      .then(() => {
        running = false;
        if (!suspended) {
          for (const entry of batch) entry.done();
        }
        pump();
      });
  };

  return {
    /** Words to say in their turn; resolves when said or dropped. */
    say: (rank: SpeechRank, words: string, sayOptions?: SayQueueOptions) =>
      add(rank, {
        words,
        scope: sayOptions?.scope,
        opening: sayOptions?.opening,
        allowReadAloud: sayOptions?.allowReadAloud,
        stillWanted: sayOptions?.stillWanted,
        leadIn: sayOptions?.leadIn,
      }),
    /** Something longer to run in its turn (a reply with its gesture and lead-in). */
    run: (rank: SpeechRank, run: () => Promise<void>, scope?: VoiceScope) => add(rank, { run, scope }),
    /** Looks again: the owner stopped talking or returned to a page with queued audio. */
    pump,
    /** Flushes any pending manual interrupt count against `scope` before a page transition. */
    syncInterruptsFor: (scope: VoiceScope | null) => syncInterrupts(scope),
    /** Something is being said or waits to be on the currently visible page. */
    busy: () => running || pending.some((entry) => isVisible(entry.scope)),
    /** Number of queued entries waiting (for a specific scope, or across all scopes). */
    pendingCount: (scope?: VoiceScope) =>
      scope ? pending.filter((entry) => entry.scope === scope).length : pending.length,
    /** Drops every queued entry belonging to `scope`. */
    clearScope: (scope: VoiceScope) => {
      const kept: Entry[] = [];
      for (const entry of pending) {
        if (entry.scope === scope) entry.done();
        else kept.push(entry);
      }
      pending = kept;
    },
    /** Tests only: empties every pending queue and resets interrupt watermarks. */
    resetForTests: () => {
      for (const entry of pending) entry.done();
      pending = [];
      running = false;
      seq = 0;
      lastInterrupts = null;
      globalInterruptGen = 0;
      scopeInterruptGen.clear();
    },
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

function currentDefaultVoiceScope(): VoiceScope {
  const voiceSession = notificationSpeechMod.voiceModeSessionId?.();
  if (voiceSession) return sessionVoiceScope(voiceSession);
  const surface = activeVoiceSurface();
  if (surface && surface !== "other") return surface;
  return CHAT_VOICE_SCOPE;
}

function prepareHiddenSpeech(words: string): Promise<AudioBuffer | null> {
  if (typeof speechMod.prepareSpeech !== "function" || typeof AudioContext === "undefined") {
    return Promise.resolve(null);
  }
  const prefs = loadVoicePreferences();
  if (prefs.voiceSource !== "engine") return Promise.resolve(null);
  const clean = sayableText(words);
  if (!clean) return Promise.resolve(null);
  return speechMod.prepareSpeech(clean, prefs.engineVoice, "ahead").catch(() => null);
}

/** Words in the owner's chosen reply voice. Voice mode (or Read Aloud when allowed) only. */
async function sayInVoiceMode(words: string, rank: SpeechRank, detail: SayHandlerOptions): Promise<void> {
  await acknowledging;
  if (detail.interrupted()) return;
  const prefs = loadVoicePreferences();
  const allowed = notificationSpeechMod.isVoiceModeOpen() || Boolean(detail.allowReadAloud && prefs.readAloud);
  if (!allowed) return;
  if (detail.stillWanted && !detail.stillWanted()) return;
  if (!isVoiceScopeVisible(detail.scope)) {
    detail.onSuspend(words, detail.prepared ?? null);
    return;
  }

  let toSay = words;
  if (detail.leadIn) {
    toSay = await detail.leadIn(words, detail.interrupted);
    if (!toSay || detail.interrupted()) return;
    if (!isVoiceScopeVisible(detail.scope)) {
      detail.onSuspend(toSay, toSay === words ? (detail.prepared ?? null) : null);
      return;
    }
  }

  const gesture = GESTURED_RANKS.includes(rank) ? spokenPart : null;
  const canUsePrepared =
    detail.prepared && toSay === words && typeof speechMod.playPrepared === "function";
  if (canUsePrepared) {
    await speechMod.playPrepared(detail.prepared!, RANK_WHAT[rank], {
      text: toSay,
      onStart: gesture && !detail.leadIn ? () => gesture(toSay) : undefined,
      onSuspend: () => detail.onSuspend(toSay, detail.prepared),
    });
    return;
  }

  await speechMod.speak(toSay, {
    voiceName: prefs.speechVoice || undefined,
    lang: prefs.language || undefined,
    source: prefs.voiceSource,
    engineVoice: prefs.voiceSource === "mediapipe" ? prefs.mediapipeTtsVoice || prefs.engineVoice : prefs.engineVoice,
    mediapipeModel: prefs.mediapipeTtsModel,
    onPart: gesture
      ? (part, index) => {
          if (!detail.leadIn || index >= 1) gesture(part);
        }
      : undefined,
    what: RANK_WHAT[rank],
    onSuspend: (remaining) => detail.onSuspend(remaining, null),
  });
}

export const speechQueue = createSpeechQueue({
  say: sayInVoiceMode,
  blocked: isOwnerTalking,
  interrupts: () => speechMod.speechInterrupts(),
  isVisible: isVoiceScopeVisible,
  isManaged: isVoiceSurfaceManaged,
  defaultScope: currentDefaultVoiceScope,
  prepare: prepareHiddenSpeech,
});

// When the owner switches pages (Chat <-> Station, or to Settings/Design/etc.),
// immediately suspend current playback (preserving unsaid audio in that page's queue)
// and resume any pre-recorded audio waiting for the page just entered.
subscribeActiveVoiceSurface((_next, previous) => {
  speechQueue.syncInterruptsFor(previous);
  speechMod.suspendSpeaking?.();
  speechQueue.pump();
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
export const sayVoiceLine = (words: string, scope?: VoiceScope) =>
  speechQueue.say(SPEECH_RANK.approval, words, scope ? { scope } : undefined);
