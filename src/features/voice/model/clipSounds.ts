// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { agentWorkingNow } from "./agentActivity";
import { isOwnerTalking, speechQueue } from "./speechQueue";
import { synthesize } from "./engineSpeech";
import { clipsForMoment, GESTURE_CLIPS, hasWrittenLaugh, momentForReply, type Moment } from "./gestures";
import { TONE_CLIPS, callFor, graveTone, type Call } from "./gestureTone";
import { isVoiceModeOpen } from "./notificationSpeech";
import { decodeSound, isSpeaking, playEffect, sayEffect, subscribeSpeaking } from "./speech";
import { loadVoicePreferences } from "./voicePreferences";
import { isVoiceSurfaceSilent, subscribeActiveVoiceSurface } from "./voiceSurface";

/*
 * The short sentences the VRoid character says with its animations (the owner,
 * 2026-10-31, and 2026-11-07: plain words, never a drawn-out "hmmmm" or a
 * laugh, which the speech model has no emotion to say right): "That worked!"
 * as it jumps for joy, "Let me think about that." as it thinks. One table,
 * clip → sentence (`CLIP_SOUNDS`), beside the gesture table (gestures.ts);
 * every clip there has one (clipSounds.test.ts).
 *
 * Each is made with voice mode's own text-to-speech, in the voice the owner
 * chose for replies (Settings › Voice: the engine's voice, made once per voice
 * and kept in memory, or this computer's), never a new voice or a sound file.
 * The recorded laughs bundled in src-tauri/resources/voice/sounds/ (listed by
 * bundledVoice.ts) are no longer played; they stay for the emotion work the
 * owner left for later.
 *
 * The rules (the owner's): never over a reply, or while one is being made
 * ready; a reply starting stops a sound; mute is the microphone only, so the
 * sounds go on while muted; none outside voice mode, or with Settings ›
 * Voice "Sounds with animations" off. The filler sounds (waiting, thinking) go by
 * the agent's work, not by the animations (the owner, 2026-11-04: "not just
 * random"): only while voice mode's session is really working, at most one in
 * `FILLER_MIN_GAP_MS`, never over speech or the owner talking (`fillerAllowed`);
 * silent when nothing runs. A hello plays once each time voice mode opens, not
 * each time the owner comes back to its page and the character walks in again.
 * Two ways in:
 *   - a gesture or loop the character starts on its own (arriving, waving,
 *     thinking, the idle stages): `playClipSound`, from ui/avatar/
 *     VoiceAvatar.tsx as VrmAvatar.tsx starts the clip;
 *   - a reply's gesture (gestures.ts `momentForReply`): `replyLeadIn`, from
 *     readAloud.ts, which picks the clip, plays its sound and says the reply
 *     after it, so the sound starts with its clip and the reply is never
 *     talked over or cut.
 */

/** What a clip says: a short sentence, spoken. */
export type ClipSound = { say: string };

/**
 * Every clip in the gesture table, and its sentence.
 *
 * PLAIN WORDS ONLY (the owner, 2026-11-07): the speech model has no emotion, so drawn-out
 * sounds ("hmmmm", "yahoooo") and laughs came out wrong. Each clip says a short sentence of
 * what the moment means, which any voice says right.
 */
export const CLIP_SOUNDS: Readonly<Record<string, ClipSound>> = {
  bored: { say: "I'm here when you need me." },
  bow: { say: "Goodbye for now." },
  bragging: { say: "Look at that." },
  cheer: { say: "We did it!" },
  cheer_jump: { say: "That worked!" },
  clap: { say: "Well done." },
  dance_groove: { say: "Feeling good today." },
  dancing: { say: "Feeling good today." },
  exiting_hello: { say: "See you soon." },
  finger_shot: { say: "Got it." },
  idle_relaxed: { say: "All quiet here." },
  laugh_big: { say: "That's really funny." },
  laugh_small: { say: "That's a good one." },
  nod_yes: { say: "Yes, I agree." },
  posing: { say: "How does this look?" },
  shake_no: { say: "No, not that one." },
  shrug: { say: "I'm not sure." },
  thinking: { say: "Let me think about that." },
  thinking_left_hand: { say: "Let me see." },
  victory: { say: "Yes, it's done." },
  waiting: { say: "Still working on it." },
  walk_in_from_left: { say: "Hi, I'm here." },
  walk_in_from_right: { say: "Hi, I'm here." },
  wave: { say: "Hey, good to see you." },
  wave_hello: { say: "Hi there." },
  wave_hello_left_hand: { say: "Hello." },
  // The owner's 2026-11-20 pack, in the same plain words.
  asking_for_forgiveness: { say: "I'm sorry about that." },
  asking_you_your_decision: { say: "What would you like to do?" },
  ex_happy: { say: "This is great news." },
  happy_pose: { say: "I'm happy about that." },
  made_a_mistake_pose: { say: "That was my mistake." },
  posing_cute: { say: "Do you like it?" },
  posing_desperate_for_attention: { say: "Please talk to me." },
  posing_for_attention: { say: "Over here." },
  relax_pose: { say: "Taking it easy." },
  replying_with_ok: { say: "Okay, got it." },
  showing_affection: { say: "I'm glad you're here." },
  sitting_down_showing_affection: { say: "Stay a while." },
  sitting_on_floor_looking_at_you: { say: "I'm right here." },
  something_got_stuck_in_right_leg: { say: "Hold on, something is stuck." },
  thinking_casualty_pose: { say: "Let me look at this." },
  thinking_deep_pose: { say: "This needs some thought." },
  thinking_what_to_tell_pose: { say: "How do I put this?" },
  victory_with_both_hands: { say: "Yes, we made it!" },
  victory_with_one_hand: { say: "Done and dusted." },
  wating_for_reply: { say: "Waiting for your reply." },
};

/** The clip's name from its path or name: the file's name, lower case, without .vrma. */
export const clipName = (pathOrName: string) =>
  (pathOrName.split(/[\\/]/).pop() ?? pathOrName).replace(/\.vrma$/i, "").toLowerCase();

/** Sounds are on: voice mode is open, on a conversation page, and the owner hasn't turned them off. */
export const soundsOn = () =>
  isVoiceModeOpen() && !isVoiceSurfaceSilent() && loadVoicePreferences().clipSounds !== false;

/** A reply is being made ready to be said (readAloud.ts sets this): no sound starts meanwhile. */
let replyPending = () => false;
export function setReplyPending(pending: () => boolean) {
  replyPending = pending;
}

/** The sound playing now, to stop. */
let playing: { stop: () => void } | null = null;
let listening = false;
/** A reply starting stops a sound. */
function stopOnReply() {
  if (listening) return;
  listening = true;
  subscribeSpeaking((now) => {
    if (now) stopClipSound();
  });
}

export function stopClipSound() {
  playing?.stop();
  playing = null;
}

subscribeActiveVoiceSurface(() => {
  stopClipSound();
});

/** Engine sounds already made, per voice and words: a repeat costs nothing. */
const made = new Map<string, Promise<AudioBuffer>>();

function engineSound(text: string, voice: string): Promise<AudioBuffer> {
  const key = `${voice}\n${text}`;
  let sound = made.get(key);
  if (!sound) {
    sound = synthesize(text, voice).then(decodeSound);
    // A failure is not kept: the next time asks again.
    sound.catch(() => made.delete(key));
    made.set(key, sound);
  }
  return sound;
}

/** Plays `sound` now, unless `allowed` says no by the time it is ready; resolves when it ends or is stopped. */
async function play(sound: ClipSound, allowed: () => boolean): Promise<void> {
  stopOnReply();
  let effect: { done: Promise<void>; stop: () => void };
  const prefs = loadVoicePreferences();
  if (prefs.voiceSource === "engine") {
    const buffer = await engineSound(sound.say, prefs.engineVoice);
    if (!allowed()) return;
    effect = playEffect(buffer);
  } else {
    if (!allowed()) return;
    effect = sayEffect(sound.say, prefs.speechVoice || undefined, prefs.language || undefined);
  }
  stopClipSound();
  playing = effect;
  await effect.done;
  if (playing === effect) playing = null;
}

/** No reply is being said or made ready, and sounds are on. */
const quiet = () => soundsOn() && !isSpeaking() && !replyPending();

/** The least time between two filler sounds. */
export const FILLER_MIN_GAP_MS = 45_000;

/** The clips that say hello: a sound of the moment voice mode opens, not a filler. */
const HELLO_CLIPS = new Set(["walk_in_from_left", "walk_in_from_right", "wave_hello", "wave_hello_left_hand"]);

/** Whether a filler sound may play now. */
export function fillerAllowed(input: {
  working: boolean;
  ownerTalking: boolean;
  speechWaiting: boolean;
  sinceLastMs: number;
}): boolean {
  return input.working && !input.ownerTalking && !input.speechWaiting && input.sinceLastMs >= FILLER_MIN_GAP_MS;
}

let lastFillerAt = -Infinity;
let helloSaid = false;
/** What the first hello clip of this opening says instead of its own line (`voiceGreeting.ts`). */
let helloLine: string | null = null;

/**
 * Voice mode opened: the character says hello once, and the next filler may come. `greeting`,
 * when given, is that hello (the owner, 2026-11-11: one clear greeting with the wave, not the
 * walk-in's and the wave's own lines over each other).
 */
export function resetClipSoundTurns(greeting?: string) {
  helloSaid = false;
  helloLine = greeting ?? null;
  lastFillerAt = -Infinity;
}

/**
 * The character started `clip` on its own (a gesture, or a loop it moved
 * to): its sound, when nothing is being said or made ready and the moment
 * calls for it. Never rejects.
 */
export async function playClipSound(clip: string): Promise<void> {
  const name = clipName(clip);
  let sound = CLIP_SOUNDS[name];
  if (!sound || !quiet()) return;
  if (HELLO_CLIPS.has(name)) {
    if (helloSaid) return;
    helloSaid = true;
    if (helloLine) sound = { ...sound, say: helloLine };
  } else {
    const now = Date.now();
    const allowed = fillerAllowed({
      working: agentWorkingNow(now),
      ownerTalking: isOwnerTalking(),
      speechWaiting: speechQueue.busy(),
      sinceLastMs: now - lastFillerAt,
    });
    if (!allowed) return;
    lastFillerAt = now;
  }
  try {
    await play(sound, quiet);
  } catch {
    // No voice or no Web Audio: the clip plays silent.
  }
}

/**
 * Speaks a short touch reaction line in the character's voice when sounds are
 * enabled and nothing else is talking (never over a reply or while the owner talks).
 */
export async function playTouchSound(say: string): Promise<void> {
  if (!say.trim() || !quiet() || isOwnerTalking()) return;
  try {
    await play({ say }, () => quiet() && !isOwnerTalking());
  } catch {
    // No voice or no Web Audio: the gesture and facial expression still play.
  }
}

/** The longest a reply waits for its gesture's sound. */
export const LEAD_IN_MS = 2500;

/** The clip last played for each moment or tone, for taking turns. */
const lastOfKey = new Map<string, string>();
/** The clip last chosen for any reply or sentence: the same clip is never asked for twice in a row. */
let lastGesture = "";
/**
 * The next of `names` after the one `key` last had, from the clips Watchman ships
 * (all of them have a name in the table), taking turns. Never the clip chosen just
 * before it, whatever its key: a list with only that clip gives none this time.
 */
function pick(key: string, names: readonly string[], mustPlay = false): string {
  if (names.length === 0) return "";
  const at = names.indexOf(lastOfKey.get(key) ?? "");
  let next = names[(at + 1) % names.length]!;
  if (next === lastGesture) next = names[(at + 2) % names.length]!;
  // A laugh the voice would otherwise read out is performed even a second time running (`afterClip`).
  if (next === lastGesture && !mustPlay) return "";
  lastOfKey.set(key, next);
  lastGesture = next;
  return next;
}

/** The reply moment's clip, by name, taking turns, from the clips Watchman ships. */
const replyClip = (moment: Moment, mustPlay = false): string =>
  pick(moment, clipsForMoment(moment, new Map([...GESTURE_CLIPS].map((name) => [name, name]))), mustPlay);

/** The clip a call is played with: a moment's or a tone's. */
function clipFor(call: Call): string {
  return call.kind === "moment" ? replyClip(call.moment) : pick(call.tone, TONE_CLIPS[call.tone]);
}

/**
 * The gesture for one sentence as it is being said (readAloud.ts, per sentence): the
 * clip its tone calls for (gestureTone.ts `callFor`: grief, bad news, good news, a
 * party, a laugh, a surprise, a thought, an explanation, and a chat's own moments),
 * taking turns, never the one before. Null for a sentence that calls for none, which
 * leaves the character in its automatic animations until the next moment. A laugh
 * written out is left to the voice and the words (a laugh clip would perform it
 * again), and no sound goes with a sentence's gesture. Called per sentence, so a long
 * reply or a list of news stories moves through the clips instead of keeping one pose.
 */
export function sentenceGesture(words: string): string | null {
  const call = callFor(words);
  if (!call) return null;
  if (call.kind === "moment" && (call.moment === "laugh" || call.moment === "giggle") && hasWrittenLaugh(words)) return null;
  return clipFor(call) || null;
}

/** Forget the clip last chosen (a new conversation, and tests). */
export function resetSentenceGestures(): void {
  lastGesture = "";
  lastOfKey.clear();
}

/**
 * A reply is about to be said (readAloud.ts): the gesture its words call for
 * (gestures.ts `momentForReply`), and its sound, played now, before the
 * reply. `clip` tells the character which clip to play with it; `done`
 * resolves when the sound ends (readAloud.ts waits at most `LEAD_IN_MS`).
 * Null when the words call for no gesture.
 */
export function replyLeadIn(words: string): { clip: string; done: Promise<void> } | null {
  // Grief and bad news: the gesture alone, no cheerful sound before the words.
  const grave = graveTone(words);
  if (grave) {
    const clip = pick(grave, TONE_CLIPS[grave]);
    return clip ? { clip, done: Promise.resolve() } : null;
  }
  const moment = momentForReply(words);
  if (!moment) return null;
  const clip = replyClip(moment, moment === "laugh" || moment === "giggle");
  if (!clip) return null;
  const sound = CLIP_SOUNDS[clip];
  // Nothing is being said yet: the reply waits for this.
  const now = () => soundsOn() && !isSpeaking();
  if (!sound || !now()) return { clip, done: Promise.resolve() };
  return { clip, done: play(sound, now).catch(() => undefined) };
}
