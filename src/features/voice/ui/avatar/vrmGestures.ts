// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type * as THREE from "three";
import {
  CODE_TALK_GESTURES,
  GESTURE_CLIPS,
  IDLE_STAGES,
  SILENT_GESTURES,
  TALK_GESTURES,
  clipsByName,
  clipsForMoment,
  idleStage,
  momentForReply,
  nextGesture as nextGestureClip,
  type Side,
} from "../../model/gestures";

/** How often the idle stages are looked at, ms. */
export const IDLE_CHECK_MS = 5000;

type GestureQueueOptions = {
  /**
   * Plays a clip (VrmAvatar.tsx `play`): `once` for a gesture, `sound` off for a
   * reply's, `walkOff` for the one clip the character leaves by.
   */
  play: (path: string, once: boolean, sound: boolean, walkOff: boolean) => Promise<boolean>;
  /** The action playing now. */
  current: () => THREE.AnimationAction | null;
  /** Stops the automatic animations while gestures play. */
  stopRotation: () => void;
  /** Back to the automatic animations for the pose. */
  applyPose: () => void;
  /** Called when a one-shot gesture finishes and nothing else is queued; defaults to `applyPose`. */
  onRestore?: () => void;
  disposed: () => boolean;
};

/**
 * Gestures (model/gestures.ts): each played whole and once, in order, then
 * the automatic animations take over again.
 *
 * Walking off is the one clip nothing comes after (the owner, 2026-11-04): from
 * `walkOff` until `comeBack` the queue stays busy, so neither a gesture, the
 * idle watch, a clip still loading nor the walk's own end can start another clip
 * and put the character back on its place before it goes.
 *
 * Called by `mountStage` (VrmAvatar.tsx); calls `play`, `stopRotation`,
 * `applyPose`, `nextGestureClip`, `momentForReply`, `clipsForMoment`.
 */
export function createGestureQueue(options: GestureQueueOptions) {
  const queue: { path: string; silent: boolean }[] = [];
  /** His gesture clips by name, for `nextGesture`. */
  const gestures = new Map<string, string>();
  let gesturing: THREE.AnimationAction | null = null;
  let busy = false;
  let leaving = false;
  /** The latest clip asked for: the answer to an older `play` moves nothing on. */
  let latest = 0;

  const nextGesture = () => {
    const next = queue.shift();
    if (!next) {
      busy = false;
      gesturing = null;
      (options.onRestore ?? options.applyPose)();
      return;
    }
    busy = true;
    options.stopRotation();
    const mine = ++latest;
    void options.play(next.path, true, !next.silent, false).then((started) => {
      if (options.disposed() || mine !== latest) return;
      if (started) gesturing = options.current();
      else nextGesture();
    });
  };
  const add = (path: string, silent: boolean) => {
    if (leaving) return;
    queue.push({ path, silent });
    if (!busy) nextGesture();
  };
  /** The clip a reply's sentence last asked for: it is never asked for twice in a row. */
  let lastReplyPath = "";
  /**
   * A reply's gesture, queued so the character keeps up with what is being said: one
   * waiting at most, the newest (a sentence said while the clip before it still plays
   * would otherwise make the character gesture for words long gone), and never the
   * clip it just played. Between gestures it is back in its automatic animations.
   */
  const addReply = (path: string) => {
    if (leaving || path === lastReplyPath) return;
    lastReplyPath = path;
    for (let i = queue.length - 1; i >= 0; i -= 1) if (queue[i]!.silent) queue.splice(i, 1);
    add(path, true);
  };
  /** Plays a gesture for `names`; `silent` for a reply's, whose sound came before the reply. */
  const gesture = (names: readonly string[], side: Side = "center", silent = false) => {
    if (leaving) return false;
    // Turns kept across mounts (gestures.ts `nextGesture`), so each of a moment's clips comes round.
    const path = nextGestureClip(names, gestures, side);
    if (!path) return false;
    add(path, silent);
    return true;
  };

  return {
    gesture,
    /** A gesture is playing or queued. */
    busy: () => busy,
    /** Learns which of the found clips are named gestures. */
    learn(paths: readonly string[]) {
      for (const [name, path] of clipsByName(paths)) if (GESTURE_CLIPS.has(name) || SILENT_GESTURES.has(name)) gestures.set(name, path);
    },
    /**
     * A reply's gesture: its sound was played before the reply (readAloud.ts
     * lead-in, model/clipSounds.ts), with the clip it chose when this
     * character has it; so the gesture itself is silent.
     */
    say(text: string, clip?: string | null) {
      if (leaving) return;
      const chosen = clip ? gestures.get(clip) : undefined;
      if (chosen) {
        addReply(chosen);
        return;
      }
      const moment = momentForReply(text);
      if (!moment) return;
      const path = nextGestureClip(clipsForMoment(moment, gestures), gestures, "center");
      if (path) addReply(path);
    },
    /**
     * Walks off by `clip` at once, silent, over whatever is playing, with
     * everything waiting dropped (VrmAvatar.tsx `Stage.say`); false when this
     * character has none, as on a new stage asked by a replayed `said`.
     */
    walkOff(clip: string): boolean {
      const path = gestures.get(clip);
      if (!path) return false;
      queue.length = 0;
      gesturing = null;
      busy = true;
      leaving = true;
      latest += 1;
      options.stopRotation();
      void options.play(path, true, false, true);
      return true;
    },
    /**
     * Back before it was gone (VrmAvatar.tsx `Stage.say`): the queue works again,
     * and the stage walks it in afresh. False when it wasn't leaving.
     */
    comeBack(): boolean {
      if (!leaving) return false;
      leaving = false;
      busy = false;
      gesturing = null;
      latest += 1;
      queue.length = 0;
      return true;
    },
    /** A clip ran to its end: when it was the gesture, the next one, or back to the automatic animations. */
    finished(action: THREE.AnimationAction) {
      // The walk holds its last frame, out of view, until the figure goes.
      if (leaving) return;
      if (action === gesturing) {
        gesturing = null;
        nextGesture();
      }
    },
    /** Drops the gestures still waiting. */
    clear() {
      queue.length = 0;
    },
  };
}

export type GestureQueue = ReturnType<typeof createGestureQueue>;

/**
 * Quiet for a while: the idle stages (model/gestures.ts `IDLE_STAGES`), each
 * once until something happens, looked at every five seconds.
 * Called by `mountStage` (VrmAvatar.tsx); calls `canIdle`, `idleStage`, `gesture`.
 */
export function startIdleWatch(options: {
  canIdle: () => boolean;
  gesture: (names: readonly string[]) => void;
}) {
  let lastActivity = performance.now();
  let idleReached: number | null = null;
  const timer = window.setInterval(() => {
    if (!options.canIdle()) return;
    const stage = idleStage(performance.now() - lastActivity);
    if (stage === null || stage === idleReached) return;
    idleReached = stage;
    options.gesture(IDLE_STAGES[stage]!.clips);
  }, IDLE_CHECK_MS);
  return {
    /** Something happened: the quiet starts again. */
    activity() {
      lastActivity = performance.now();
      idleReached = null;
    },
    stop() {
      window.clearInterval(timer);
    },
  };
}

/** How often the talking gestures are looked at, ms. */
export const TALK_CHECK_MS = 400;

/**
 * The pause in the talking stance before the next talking gesture, ms, least and most: keeps
 * talking grounded in `talk_base` and mixes talking gestures in naturally rather than twitching
 * every 1-3 seconds.
 */
export const TALK_GAP_MS: readonly [number, number] = [6000, 10000];

/** A talking gesture at random, never `previous` again (model/gestures.ts `TALK_GESTURES`). */
export function nextTalkGesture(
  previous: string,
  random: () => number,
  source: readonly string[] = TALK_GESTURES,
): string {
  const fresh = source.filter((name) => name !== previous);
  return fresh[Math.min(fresh.length - 1, Math.floor(random() * fresh.length))]!;
}

/**
 * While she speaks: a talking gesture after each pause of `TALK_GAP_MS`, rotating
 * through all talking gestures before repeating while calm idle poses fill each gap.
 * In coding sessions (`codeMode() === true`), uses ONLY professional `talk_*` clips
 * and never casual `talking_*` poses.
 * Called by `mountStage` (VrmAvatar.tsx); calls `canTalk`, `gesture`, `nextTalkGesture`.
 */
export function startTalkGestures(options: {
  canTalk: () => boolean;
  /** Plays the named clip once, silent; false when this character hasn't got it. */
  gesture: (name: string) => boolean;
  /** When true (coding station), restricts talking gestures to professional `talk_*` clips only. */
  codeMode?: () => boolean;
  random?: () => number;
  now?: () => number;
}) {
  const random = options.random ?? Math.random;
  const now = options.now ?? (() => performance.now());
  const gap = () => TALK_GAP_MS[0] + (TALK_GAP_MS[1] - TALK_GAP_MS[0]) * random();
  let last = "";
  const seen = new Set<string>();
  let dueAt: number | null = null;
  const timer = window.setInterval(() => {
    if (!options.canTalk()) {
      dueAt = null;
      return;
    }
    const at = now();
    if (dueAt === null) {
      dueAt = at + gap();
      return;
    }
    if (at < dueAt) return;
    const activePool = options.codeMode?.() ? CODE_TALK_GESTURES : TALK_GESTURES;
    let pool = activePool.filter((name) => name !== last && !seen.has(name));
    if (!pool.length) {
      seen.clear();
      pool = activePool.filter((name) => name !== last);
    }
    const name = pool.length
      ? pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))]!
      : nextTalkGesture(last, random, activePool);
    if (options.gesture(name)) {
      last = name;
      seen.add(name);
    }
    dueAt = at + gap();
  }, TALK_CHECK_MS);
  return {
    stop() {
      window.clearInterval(timer);
    },
  };
}
