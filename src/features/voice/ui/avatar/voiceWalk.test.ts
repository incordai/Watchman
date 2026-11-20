// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import type { VRM } from "@pixiv/three-vrm";
import { WALK_OFF_CLIP } from "../../model/gestures";
import { createClipPlayer } from "./VrmAvatar";
import { createGestureQueue } from "./vrmGestures";

/*
 * The character walking off (the owner, 2026-11-04): findings 14, 15 and 16 and
 * the wake-during-walk glitch. No snap back at the end of a walk, no stale offset,
 * and the walk stays a walk whatever gesture or load is in flight.
 */

const WALK = "/clips/walk_in_from_left.vrma";
const GESTURE = "/clips/clap.vrma";

type Played = { path: string; once: boolean; sound: boolean; walkOff: boolean; answer: (started: boolean) => void };

function queue() {
  const played: Played[] = [];
  const action = {} as THREE.AnimationAction;
  const applyPose = vi.fn();
  const stopRotation = vi.fn();
  const gestures = createGestureQueue({
    play: (path, once, sound, walkOff) =>
      new Promise<boolean>((resolve) => played.push({ path, once, sound, walkOff, answer: resolve })),
    current: () => action,
    stopRotation,
    applyPose,
    disposed: () => false,
  });
  gestures.learn([WALK, GESTURE]);
  return { gestures, played, action, applyPose, stopRotation };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("while it walks off", () => {
  it("plays the walk silent, as the one clip marked to walk", () => {
    const { gestures, played, stopRotation } = queue();
    expect(gestures.walkOff(WALK_OFF_CLIP)).toBe(true);
    expect(played).toHaveLength(1);
    expect(played[0]).toMatchObject({ path: WALK, once: true, sound: false, walkOff: true });
    expect(stopRotation).toHaveBeenCalled();
  });

  it("doesn't start for a character without the clip, as on a new stage asked by a replayed line", () => {
    const { gestures, played } = queue();
    gestures.learn([]);
    const empty = createGestureQueue({
      play: async () => true,
      current: () => null,
      stopRotation: () => undefined,
      applyPose: () => undefined,
      disposed: () => false,
    });
    expect(empty.walkOff(WALK_OFF_CLIP)).toBe(false);
    expect(empty.busy()).toBe(false);
    expect(played).toEqual([]);
  });

  // Finding 14: the clip's end moved the queue on to the rotation, whose first clip
  // put the character back on its place for the last moment before it vanished.
  it("holds at the end of the walk, with nothing started after it", async () => {
    const { gestures, played, action, applyPose } = queue();
    gestures.walkOff(WALK_OFF_CLIP);
    played[0]!.answer(true);
    await settle();
    gestures.finished(action);
    expect(applyPose).not.toHaveBeenCalled();
    expect(played).toHaveLength(1);
    expect(gestures.busy()).toBe(true);
  });

  it("drops every other gesture asked for", async () => {
    const { gestures, played, action, applyPose } = queue();
    gestures.walkOff(WALK_OFF_CLIP);
    expect(gestures.gesture(["clap"])).toBe(false);
    gestures.say("well done", "clap");
    played[0]!.answer(true);
    await settle();
    gestures.finished(action);
    expect(played.map((clip) => clip.path)).toEqual([WALK]);
    expect(applyPose).not.toHaveBeenCalled();
  });

  // Finding 16: the old promise answered false, and its `.then` started the rotation
  // over the walk.
  it("isn't cancelled by a gesture still loading when it began", async () => {
    const { gestures, played, applyPose } = queue();
    gestures.gesture(["clap"]);
    expect(played[0]).toMatchObject({ path: GESTURE, walkOff: false });
    gestures.walkOff(WALK_OFF_CLIP);
    played[0]!.answer(false);
    await settle();
    expect(applyPose).not.toHaveBeenCalled();
    expect(played.map((clip) => clip.path)).toEqual([GESTURE, WALK]);
    expect(gestures.busy()).toBe(true);
  });

  it("stands where it is when the walk's own clip won't load: no other clip takes it for a walk", async () => {
    const { gestures, played, applyPose } = queue();
    gestures.walkOff(WALK_OFF_CLIP);
    played[0]!.answer(false);
    await settle();
    expect(played).toHaveLength(1);
    expect(applyPose).not.toHaveBeenCalled();
  });
});

describe("woken while it walks", () => {
  it("works again, its next clip not a walk", async () => {
    const { gestures, played } = queue();
    gestures.walkOff(WALK_OFF_CLIP);
    expect(gestures.comeBack()).toBe(true);
    expect(gestures.busy()).toBe(false);
    expect(gestures.gesture(["clap"])).toBe(true);
    expect(played[1]).toMatchObject({ path: GESTURE, walkOff: false });
  });

  it("ignores the walk's late answer", async () => {
    const { gestures, played, applyPose } = queue();
    gestures.walkOff(WALK_OFF_CLIP);
    gestures.comeBack();
    played[0]!.answer(false);
    await settle();
    expect(applyPose).not.toHaveBeenCalled();
  });

  it("has nothing to do when it wasn't walking", () => {
    expect(queue().gestures.comeBack()).toBe(false);
  });
});

function stage(clipFor: (path: string) => THREE.AnimationClip | null) {
  const scene = new THREE.Object3D();
  scene.add(Object.assign(new THREE.Object3D(), { name: "hips" }));
  const model = {
    scene,
    humanoid: { resetNormalizedPose: () => undefined, getNormalizedBoneNode: () => null },
    update: () => undefined,
  } as unknown as VRM;
  const state = {
    disposed: false,
    vrm: model,
    mixer: new THREE.AnimationMixer(scene),
    pose: { role: "idle" as const },
    walk: null as { action: THREE.AnimationAction; travel: { x: number; z: number; startsAt: number } } | null,
  };
  const clips = {
    at: async (path: string) => {
      const clip = clipFor(path);
      return clip ? ({ clip, motion: 0 } as never) : null;
    },
  };
  return { scene, state, player: createClipPlayer(state as never, clips as never, () => undefined) };
}

/** A clip whose hips move 1 m along x after standing for a second. */
const walking = (name: string) =>
  new THREE.AnimationClip(name, 2, [
    new THREE.VectorKeyframeTrack("hips.position", [0, 1, 2], [0, 0, 0, 0, 0, 0, 1, 0, 0]),
  ]);

describe("where it stands", () => {
  // Finding 16: `walkOffNext` stayed set when the walk's clip failed, and the next
  // clip, whatever it was, was then played as a walk.
  it("takes no clip for a walk but the one asked to be", async () => {
    const { player, state } = stage((path) => (path === WALK ? null : walking(path)));
    await player.play(WALK, true, false, true);
    expect(state.walk).toBeNull();
    await player.play(GESTURE, true, false);
    expect(state.walk).toBeNull();
  });

  it("walks by the clip's own travel, from where the clip sets off", async () => {
    const { player, state } = stage(walking);
    await player.play(WALK, true, false, true);
    expect(state.walk?.travel).toMatchObject({ x: 1, z: 0, startsAt: 1 });
    expect(state.walk?.action.time).toBe(1);
  });

  it("goes back on its place for any other clip", async () => {
    const { player, state, scene } = stage(walking);
    await player.play(WALK, true, false, true);
    scene.position.set(1, 0, 0);
    await player.play(GESTURE, true, false);
    expect(state.walk).toBeNull();
    expect(scene.position.x).toBe(0);
  });

  // Finding 15: with no clip to play, `stand` left it displaced by the walk.
  it("goes back on its place when there is nothing to play", async () => {
    const { player, state, scene } = stage(walking);
    await player.play(WALK, true, false, true);
    scene.position.set(1, 0, 0);
    await player.play("");
    expect(state.walk).toBeNull();
    expect(scene.position.x).toBe(0);
  });

  // The glitch: woken mid-walk it went on walking, then jumped back. Now it drops
  // where it got to, and the walk in that follows has nothing to cross-fade from.
  it("forgets the walk when woken, its offset and its clip", async () => {
    const { player, state, scene } = stage(walking);
    await player.play(WALK, true, false, true);
    scene.position.set(1, 0, 0);
    player.restart();
    expect(state.walk).toBeNull();
    expect(scene.position.x).toBe(0);
    expect(player.current()).toBeNull();
  });
});

// The owner, 2026-11-19: after a page change she stood with her arms up until a clip came; until
// her clips are in, it must be the full loading circle (VoiceAvatar.tsx shows it until she is visible).
describe("standing while her clips load", () => {
  it("keeps her hidden in the rest pose while the clips load, and shows her once they are in", async () => {
    const { player, state, scene } = stage(walking);
    scene.visible = false;
    Object.assign(state, { loading: true });
    await player.play("");
    expect(scene.visible).toBe(false);
    Object.assign(state, { loading: false });
    await player.play("");
    expect(scene.visible).toBe(true);
  });

  it("shows her as soon as a real clip plays, loading or not", async () => {
    const { player, state, scene } = stage(walking);
    scene.visible = false;
    Object.assign(state, { loading: true });
    await player.play("/clips/idle_breathe.vrma");
    expect(scene.visible).toBe(true);
  });
});
