// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ClipRole, ScoredClip } from "../../model/avatar";
import type { WorkPhase } from "../../model/agentActivity";
import {
  FALLBACK_LOOPS,
  GESTURE_CLIPS,
  LISTEN_CLIP,
  MOMENT_CLIPS,
  SCENE_CLIPS,
  SILENT_GESTURES,
  TALK_LOOP,
  clipsByName,
} from "../../model/gestures";
import { WORK_CLIPS, WORK_LOOPS } from "../../model/workGestures";

/**
 * Clips a moment of the agent's work plays once (workGestures.ts `WORK_CLIPS`: the cheer, the
 * stretch and yawn at the end of a long turn, ...). Kept out of the general rotation: the pack's
 * stretch_yawn, in no other table, became its ONLY clip and looped whenever she was not reading or
 * listening (the owner, 2026-11-11: "it keeps doing one yawn animation all the time").
 */
const WORK_MOMENT_CLIPS: ReadonlySet<string> = new Set(Object.values(WORK_CLIPS).flat());

/**
 * The owner's clips loaded so far, with how much each moves: what the
 * rotation chooses from. His named gesture clips (model/gestures.ts) stay
 * out of it, but for the thinking ones, which loop while it works, and the
 * calm ones, which loop when he has no other clips.
 */
export type ClipPools = {
  general: ScoredClip[];
  working: ScoredClip[];
  fallback: ScoredClip[];
  /** The owner's pack clips at a desk, on the floor or with a phone (gestures.ts `SCENE_CLIPS`): played by the work they fit. */
  scene: ScoredClip[];
  /** The loop while the owner speaks (gestures.ts `LISTEN_CLIP`). */
  listen: ScoredClip[];
  /** The loop while she speaks (gestures.ts `TALK_LOOP`), the talking gestures played over it. */
  talk: ScoredClip[];
};

/**
 * Empty pools.
 * Called by `mountStage` (VrmAvatar.tsx); calls nothing.
 */
export function newClipPools(): ClipPools {
  return { general: [], working: [], fallback: [], scene: [], listen: [], talk: [] };
}

/**
 * Puts a loaded clip in the pools its name belongs to. A pack clip that sits or
 * listens never joins the general rotation: it has a place and a time of its own.
 * Called by `loadClips` (VrmAvatar.tsx); calls `clipsByName`.
 */
export function poolLoadedClip(pools: ClipPools, path: string, motion: number) {
  const name = clipsByName([path]).keys().next().value ?? "";
  const clip = { path, motion };
  if (MOMENT_CLIPS.working.includes(name)) pools.working.push(clip);
  if (FALLBACK_LOOPS.includes(name)) pools.fallback.push(clip);
  if (SCENE_CLIPS.has(name)) pools.scene.push(clip);
  if (name === LISTEN_CLIP) pools.listen.push(clip);
  if (name === TALK_LOOP) pools.talk.push(clip);
  const hasItsOwnTime =
    GESTURE_CLIPS.has(name) ||
    SILENT_GESTURES.has(name) ||
    SCENE_CLIPS.has(name) ||
    name === LISTEN_CLIP ||
    name === TALK_LOOP ||
    WORK_MOMENT_CLIPS.has(name);
  if (!hasItsOwnTime) pools.general.push(clip);
}

/**
 * What the rotation plays from now. While it works: the pack loop that fits what
 * the agent is doing (workGestures.ts `WORK_LOOPS`: at the desk typing while it
 * edits, the laptop on the floor while tests run, the phone on the web), else the
 * standing thinking clips. While the owner speaks: the listening loop. Otherwise
 * the owner's general clips, else the calm fallbacks.
 * Called by the rotation in `mountStage` (VrmAvatar.tsx); calls nothing.
 */
export function rotationPool(role: ClipRole, pools: ClipPools, phase: WorkPhase | null = null): ScoredClip[] {
  if (role === "thinking") {
    const fits = phase ? WORK_LOOPS[phase] : undefined;
    const fitting = fits ? pools.scene.filter((clip) => clipsByName([clip.path]).has(fits)) : [];
    if (fitting.length) return fitting;
    if (pools.working.length) return pools.working;
  }
  if (role === "listening" && pools.listen.length) return pools.listen;
  if (role === "talking" && pools.talk.length) return pools.talk;
  return pools.general.length ? pools.general : pools.fallback;
}

/**
 * Empties the pools.
 * Called by `disposeStage` (VrmAvatar.tsx); calls nothing.
 */
export function clearClipPools(pools: ClipPools) {
  for (const pool of Object.values(pools)) pool.length = 0;
}

/**
 * Whether a started clip makes its sound: a gesture always, a loop only the
 * first after the pose changed; never when `sound` is off (a reply's gesture).
 * Called by `createClipPlayer`'s play (VrmAvatar.tsx); calls nothing.
 */
export function clipSoundDue(sound: boolean, once: boolean, loopSoundDue: boolean): boolean {
  return sound && (once || loopSoundDue);
}

/** Hips moving less than this, in metres, is standing still. */
const STILL_M = 0.02;

/** How far a walking clip's hips go, start to end, in metres, and when in the clip they set off. */
export type ClipTravel = { x: number; z: number; startsAt: number };

/**
 * Measured from the clip itself: the bundled walks stand for 2 s before moving
 * 1.26 m. Called by VrmAvatar.tsx to walk the character off; null without a hips track.
 */
export function clipTravel(clip: {
  tracks: readonly { name: string; times: ArrayLike<number>; values: ArrayLike<number> }[];
}): ClipTravel | null {
  const track = clip.tracks.find((candidate) => candidate.name.endsWith(".position"));
  if (!track || track.times.length < 2) return null;
  const { times, values } = track;
  const x0 = values[0]!;
  const z0 = values[2]!;
  let startsAt = 0;
  for (let i = 0; i < times.length; i += 1) {
    if (Math.abs(values[i * 3]! - x0) > STILL_M || Math.abs(values[i * 3 + 2]! - z0) > STILL_M) {
      startsAt = times[Math.max(0, i - 1)]!;
      break;
    }
  }
  const last = times.length - 1;
  return { x: values[last * 3]! - x0, z: values[last * 3 + 2]! - z0, startsAt };
}

/**
 * Where the model's root stands while it walks off, so the walk starts where it
 * stands, not where the clip starts: the clip's own distance, turned with the
 * model (`rotationY`, a VRM 0 model faces the other way), and grown with the
 * clip's weight, so the half-second cross-fade into it doesn't jump.
 */
export function walkOffset(travel: ClipTravel, rotationY: number, weight: number): { x: number; z: number } {
  const cos = Math.cos(rotationY);
  const sin = Math.sin(rotationY);
  return {
    x: (travel.x * cos + travel.z * sin) * weight,
    z: (travel.z * cos - travel.x * sin) * weight,
  };
}

/**
 * Whether an idle stage may play now: a character is up, no gesture is
 * playing, and it is listening or idle.
 * Called by `mountStage`'s idle watch (VrmAvatar.tsx); calls nothing.
 */
export function idleAllowed(hasModel: boolean, busy: boolean, role: ClipRole): boolean {
  return hasModel && !busy && (role === "listening" || role === "idle");
}
