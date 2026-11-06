import { readBinaryFile } from "../../../platform/tauri/fs";
import { agentWorkingNow } from "./agentActivity";
import { isOwnerTalking, speechQueue } from "./speechQueue";
import { synthesize } from "./engineSpeech";
import { clipsForMoment, GESTURE_CLIPS, hasWrittenLaugh, momentForReply, type Moment } from "./gestures";
import { TONE_CLIPS, callFor, graveTone, type Call } from "./gestureTone";
import { isVoiceModeOpen } from "./notificationSpeech";
import { decodeSound, isSpeaking, playEffect, sayEffect, subscribeSpeaking } from "./speech";
import { loadVoicePreferences } from "./voicePreferences";

/*
 * The short sounds the VRoid character makes with its animations (the owner,
 * 2026-10-31): "yahoooo!" as it jumps for joy, "hmmmm" when bored, a laugh
 * with a laugh. One table, clip → sound (`CLIP_SOUNDS`), beside the gesture
 * table (gestures.ts); every clip there has one (clipSounds.test.ts).
 *
 * A spoken sound is made with voice mode's own text-to-speech, in the voice
 * the owner chose for replies (Settings › Voice: the engine's voice, made
 * once per voice and kept in memory, or this computer's), never a new voice
 * or a sound file. A laugh is a recorded file, since speech can't laugh: the
 * bundled ones (src-tauri/resources/voice/sounds/, found by bundledVoice.ts
 * from the folder's contents, a "giggle…" file being a light laugh and any
 * other a big one), taking turns. With no file a laugh is silent, never a
 * spoken "haha".
 *
 * The rules (the owner's): never over a reply, or while one is being made
 * ready; a reply starting stops a sound; mute is the microphone only, so the
 * sounds go on while muted; none outside voice mode, or with Settings ›
 * Voice "Sounds with animations" off. The filler sounds ("ahh", "hmm") go by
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

/** What a clip says: a few words, spoken; or a laugh, recorded. */
export type ClipSound = { say: string } | { laugh: "big" | "light" };

/**
 * Every clip in the gesture table, and its sound.
 *
 * THE LONG SPELLINGS ARE MEASURED, on the engine's voice (the owner, 2026-11-04: "hm"
 * sounded cut short, it should be a long "hmmmm"). Speech length follows the letters
 * the engine can draw out, and not all of them: `hm` is 0.31 s of sound, 13 letters
 * of `hmmm` 1.17 s, 17 letters 1.44 s; `ahh` is 0.32 s and more `h`s add nothing
 * (`ahhhhhhhhhhhhhh` 0.35 s). `aaaah` is 1.04 s at 14 `a`s, its longest in one breath:
 * from 15 `a`s the engine breaks it into parts with silence between (0.3 s at 19), which
 * sounds like two "ah"s, not a long one. `yahoo!` is 0.47 s and `yahooooo!` hardly
 * more (0.51 s); 14 `o`s give 0.81 s, in one breath.
 */
export const CLIP_SOUNDS: Readonly<Record<string, ClipSound>> = {
  bored: { say: "hmmmmmmmmmmmmmmmm" },
  bow: { say: "bye!" },
  bragging: { say: "ta-da!" },
  cheer_jump: { say: "yahoooooooooooooo!" },
  clap: { say: "woo!" },
  dance_groove: { say: "la-la-la" },
  dancing: { say: "la-la-la" },
  exiting_hello: { say: "bye!" },
  finger_shot: { say: "pew!" },
  idle_relaxed: { say: "aaaaaaaaaaaaaah" },
  laugh_big: { laugh: "big" },
  laugh_small: { laugh: "light" },
  nod_yes: { say: "mm-hm" },
  posing: { say: "ta-da!" },
  shake_no: { say: "nuh-uh" },
  shrug: { say: "hmmmmmmmm?" },
  thinking: { say: "hmmmmmmmmmmmm" },
  thinking_left_hand: { say: "hmmmmmmmm, let's see" },
  victory: { say: "yes!" },
  waiting: { say: "hmmmmmmmmmmmm" },
  walk_in_from_left: { say: "hey!" },
  walk_in_from_right: { say: "hey!" },
  wave_hello: { say: "hi!" },
  wave_hello_left_hand: { say: "hello!" },
};

/** The clip's name from its path or name: the file's name, lower case, without .vrma. */
export const clipName = (pathOrName: string) =>
  (pathOrName.split(/[\\/]/).pop() ?? pathOrName).replace(/\.vrma$/i, "").toLowerCase();

/** The recorded laughs, by kind, from the bundled sound files' names: "giggle…" light, any other big. */
export function laughFiles(paths: readonly string[]): { big: string[]; light: string[] } {
  const big: string[] = [];
  const light: string[] = [];
  for (const path of [...paths].sort()) (clipName(path).startsWith("giggle") ? light : big).push(path);
  return { big, light };
}

/** The bundled sound files, set by VoiceAvatar.tsx once bundledVoice.ts has found them. */
let soundFiles: string[] = [];
export function setSoundFiles(paths: readonly string[]) {
  soundFiles = [...paths];
}

const lastLaugh = new Map<"big" | "light", string>();
/** The next recorded laugh of `kind`, taking turns; the other kind's when it has none; "" with no file at all. */
export function nextLaugh(kind: "big" | "light", paths: readonly string[] = soundFiles): string {
  const files = laughFiles(paths);
  const own = files[kind].length ? files[kind] : files[kind === "big" ? "light" : "big"];
  if (own.length === 0) return "";
  const at = own.indexOf(lastLaugh.get(kind) ?? "");
  const next = own[(at + 1) % own.length]!;
  lastLaugh.set(kind, next);
  return next;
}

/** Sounds are on: voice mode is open and the owner hasn't turned them off. */
export const soundsOn = () => isVoiceModeOpen() && loadVoicePreferences().clipSounds !== false;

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

/** Engine sounds already made, per voice and words: a repeat costs nothing. */
const made = new Map<string, Promise<AudioBuffer>>();
/** Recorded sounds already read and decoded, per file. */
const decoded = new Map<string, Promise<AudioBuffer>>();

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

function fileSound(path: string): Promise<AudioBuffer> {
  let sound = decoded.get(path);
  if (!sound) {
    sound = readBinaryFile(path).then((bytes) => decodeSound(bytes.slice().buffer as ArrayBuffer));
    sound.catch(() => decoded.delete(path));
    decoded.set(path, sound);
  }
  return sound;
}

/** Plays `sound` now, unless `allowed` says no by the time it is ready; resolves when it ends or is stopped. */
async function play(sound: ClipSound, allowed: () => boolean): Promise<void> {
  stopOnReply();
  let effect: { done: Promise<void>; stop: () => void };
  if ("laugh" in sound) {
    const file = nextLaugh(sound.laugh);
    if (!file) return;
    const buffer = await fileSound(file);
    if (!allowed()) return;
    effect = playEffect(buffer);
  } else {
    const prefs = loadVoicePreferences();
    if (prefs.voiceSource === "engine") {
      const buffer = await engineSound(sound.say, prefs.engineVoice);
      if (!allowed()) return;
      effect = playEffect(buffer);
    } else {
      if (!allowed()) return;
      effect = sayEffect(sound.say, prefs.speechVoice || undefined, prefs.language || undefined);
    }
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

/** Voice mode opened: the character says hello once, and the next filler may come. */
export function resetClipSoundTurns() {
  helloSaid = false;
  lastFillerAt = -Infinity;
}

/**
 * The character started `clip` on its own (a gesture, or a loop it moved
 * to): its sound, when nothing is being said or made ready and the moment
 * calls for it. Never rejects.
 */
export async function playClipSound(clip: string): Promise<void> {
  const name = clipName(clip);
  const sound = CLIP_SOUNDS[name];
  if (!sound || !quiet()) return;
  if (HELLO_CLIPS.has(name)) {
    if (helloSaid) return;
    helloSaid = true;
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
