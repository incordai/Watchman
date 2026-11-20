// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { newFace, stepBlink, stepMouth } from "./vrmFace";
import {
  clearClipPools,
  clipSoundDue,
  idleAllowed,
  newClipPools,
  poolLoadedClip,
  rotationPool,
  clipTravel,
  walkOffset,
} from "./vrmClips";

// SPEC CHANGED 2026-11-11 by the owner ("most have a laptop and mobile: set them like agent is
// working, agent is testing"): the loop that fits the work is now one of his pack's desk, floor and
// phone clips (the `scene` pool); the standing thinking clips stay for work with no fitting loop.
describe("the thinking loop by the agent's work", () => {
  const pools = {
    ...newClipPools(),
    working: [
      { path: "/c/thinking.vrma", motion: 1 },
      { path: "/c/thinking_left_hand.vrma", motion: 1 },
      { path: "/c/waiting.vrma", motion: 1 },
    ],
    scene: [
      { path: "/c/laptop_read_stand.vrma", motion: 1 },
      { path: "/c/laptop_type_stand.vrma", motion: 1 },
      { path: "/c/floor_laptop.vrma", motion: 1 },
      { path: "/c/phone_scroll.vrma", motion: 1 },
    ],
  };
  const names = (phase: Parameters<typeof rotationPool>[2]) => rotationPool("thinking", pools, phase).map((c) => c.path);

  // SPEC CHANGED 2026-11-19 by the owner (no desk): the laptop is held standing.
  it("plays the pack loop that fits what is running", () => {
    expect(names("reading")).toEqual(["/c/laptop_read_stand.vrma"]);
    expect(names("editing")).toEqual(["/c/laptop_type_stand.vrma"]);
    expect(names("testing")).toEqual(["/c/floor_laptop.vrma"]);
    expect(names("web")).toEqual(["/c/phone_scroll.vrma"]);
  });

  it("keeps the standing thinking clips in turn with no tool out", () => {
    expect(names(null)).toEqual(pools.working.map((c) => c.path));
  });

  it("falls back to the standing ones when this character lacks the loop that fits", () => {
    const without = { ...pools, scene: pools.scene.slice(0, 1) };
    expect(rotationPool("thinking", without, "testing")).toEqual(without.working);
  });

  it("breathes and listens while the owner speaks, when it has the clip", () => {
    const listen = [{ path: "/c/idle_breathe.vrma", motion: 1 }];
    expect(rotationPool("listening", { ...pools, listen })).toBe(listen);
    expect(rotationPool("listening", pools)).toBe(pools.fallback);
  });
});

describe("walking off", () => {
  /** The bundled left-to-right walk's shape: stands 2 s, then 1.26 m to the right. */
  const walk = {
    tracks: [
      { name: "hips.quaternion", times: [0, 1], values: [0, 0, 0, 1, 0, 0, 0, 1] },
      {
        name: "hips.position",
        times: [0, 2, 3, 6],
        values: [-1.26, 0.9, 0, -1.26, 0.9, 0, -1.07, 0.9, 0, 0, 0.9, 0],
      },
    ],
  };

  it("measures how far the clip's hips go, and when they set off", () => {
    const travel = clipTravel(walk)!;
    expect(travel.x).toBeCloseTo(1.26);
    expect(travel.z).toBeCloseTo(0);
    expect(travel.startsAt).toBe(2);
  });

  it("has nothing to measure without a hips track", () => {
    expect(clipTravel({ tracks: [walk.tracks[0]!] })).toBeNull();
  });

  it("starts where it stands: no move at all while the clip has no weight, the whole distance at full weight", () => {
    const travel = clipTravel(walk)!;
    expect(walkOffset(travel, 0, 0)).toEqual({ x: 0, z: 0 });
    expect(walkOffset(travel, 0, 1).x).toBeCloseTo(1.26);
    expect(walkOffset(travel, 0, 0.5).x).toBeCloseTo(0.63);
  });

  it("turns the distance with a model that faces the other way", () => {
    const at = walkOffset(clipTravel(walk)!, Math.PI, 1);
    expect(at.x).toBeCloseTo(-1.26);
    expect(at.z).toBeCloseTo(0);
  });
});

describe("the VRoid face, frame by frame", () => {
  it("waits two to six seconds for the first blink", () => {
    expect(newFace(() => 0).blinkIn).toBe(2);
    expect(newFace(() => 1).blinkIn).toBe(6);
    expect(newFace(() => 0.5)).toMatchObject({ blinkPhase: -1, mouth: 0, wasSpeaking: false });
  });

  it("counts down, then closes and opens the eyes over a quarter second, then waits two to seven seconds", () => {
    const face = newFace(() => 0);
    expect(stepBlink(face, 1.5)).toBeNull();
    expect(stepBlink(face, 0.5)).toBeNull();
    expect(face.blinkPhase).toBe(0);
    expect(stepBlink(face, 0.0625)).toBeCloseTo(0.5);
    expect(stepBlink(face, 0.0625)).toBeCloseTo(1);
    expect(stepBlink(face, 0.0625)).toBeCloseTo(0.5);
    expect(stepBlink(face, 0.0625, () => 1)).toBe(0);
    expect(face.blinkPhase).toBe(-1);
    expect(face.blinkIn).toBe(7);
  });

  it("keeps the mouth shut, without reading the voice, while nothing is said", () => {
    const face = newFace(() => 0);
    let reads = 0;
    expect(stepMouth(face, false, () => (reads++, 1), 1000)).toBe(0);
    expect(reads).toBe(0);
  });

  it("opens the mouth with a loud voice, eased, and remembers when it was heard", () => {
    const face = newFace(() => 0);
    const first = stepMouth(face, true, () => 1, 1000);
    expect(first).toBeGreaterThan(0);
    expect(face.speakingSince).toBe(1000);
    expect(face.lastHeard).toBe(1000);
    const second = stepMouth(face, true, () => 1, 1016);
    expect(second).toBeGreaterThan(first);
    expect(face.speakingSince).toBe(1000);
  });
});

describe("the VRoid clip pools", () => {
  it("sorts a loaded clip by its name: thinking loops, calm fallbacks, general clips", () => {
    const pools = newClipPools();
    poolLoadedClip(pools, "/c/thinking.vrma", 1);
    poolLoadedClip(pools, "/c/Idle_Relaxed.vrma", 2);
    poolLoadedClip(pools, "/c/waiting.vrma", 2);
    poolLoadedClip(pools, "/c/dance.vrma", 3);
    // "waiting" is both a thinking loop and a calm fallback; neither is a general clip.
    expect(pools.working.map((c) => c.path)).toEqual(["/c/thinking.vrma", "/c/waiting.vrma"]);
    expect(pools.fallback.map((c) => c.path)).toEqual(["/c/Idle_Relaxed.vrma", "/c/waiting.vrma"]);
    expect(pools.general).toEqual([{ path: "/c/dance.vrma", motion: 3 }]);
  });

  it("keeps the pack's laptop, floor, listening and talking clips out of the general rotation", () => {
    const pools = newClipPools();
    poolLoadedClip(pools, "/c/laptop_type_stand.vrma", 1);
    poolLoadedClip(pools, "/c/floor_hug_knees.vrma", 1);
    poolLoadedClip(pools, "/c/idle_breathe.vrma", 1);
    poolLoadedClip(pools, "/c/stretch_yawn.vrma", 1);
    poolLoadedClip(pools, "/c/talk_base.vrma", 1);
    poolLoadedClip(pools, "/c/talk_explain.vrma", 1);
    poolLoadedClip(pools, "/c/laptop_take_out.vrma", 1);
    expect(pools.scene.map((c) => c.path)).toEqual(["/c/laptop_type_stand.vrma", "/c/floor_hug_knees.vrma", "/c/laptop_take_out.vrma"]);
    expect(pools.listen.map((c) => c.path)).toEqual(["/c/idle_breathe.vrma"]);
    // The talking stance loops while she speaks; its gestures play over it, one at a time (vrmGestures.ts).
    expect(pools.talk.map((c) => c.path)).toEqual(["/c/talk_base.vrma"]);
    // The stretch plays once at the end of a long turn (workGestures.ts), never in the general
    // rotation: as its only clip it looped all the time (the owner, 2026-11-11).
    expect(pools.general).toEqual([]);
  });

  it("with only the shipped clips, the general rotation is empty, so idle and talking play the calm loops", () => {
    const pools = newClipPools();
    for (const name of ["stretch_yawn", "cheer_jump", "victory", "idle_relaxed", "waiting", "idle_breathe", "laptop_type_stand"]) {
      poolLoadedClip(pools, `/c/${name}.vrma`, 1);
    }
    expect(pools.general).toEqual([]);
    expect(rotationPool("idle", pools).map((c) => c.path)).toEqual(["/c/idle_relaxed.vrma", "/c/waiting.vrma"]);
    // Without the talking stance (a character with clips of its own only), talking plays the calm loops.
    expect(rotationPool("talking", pools).map((c) => c.path)).toEqual(["/c/idle_relaxed.vrma", "/c/waiting.vrma"]);
  });

  it("stands in the talking stance while she speaks, when it has the clip", () => {
    const pools = newClipPools();
    poolLoadedClip(pools, "/c/idle_relaxed.vrma", 1);
    poolLoadedClip(pools, "/c/talk_base.vrma", 1);
    expect(rotationPool("talking", pools).map((c) => c.path)).toEqual(["/c/talk_base.vrma"]);
    expect(rotationPool("idle", pools).map((c) => c.path)).toEqual(["/c/idle_relaxed.vrma"]);
  });

  it("plays the thinking clips while it thinks, else the general ones, else the fallbacks", () => {
    const pools = newClipPools();
    expect(rotationPool("thinking", pools)).toBe(pools.fallback);
    pools.general.push({ path: "g", motion: 1 });
    expect(rotationPool("thinking", pools)).toBe(pools.general);
    pools.working.push({ path: "w", motion: 1 });
    expect(rotationPool("thinking", pools)).toBe(pools.working);
    expect(rotationPool("talking", pools)).toBe(pools.general);
    clearClipPools(pools);
    expect(pools).toEqual({ general: [], working: [], fallback: [], scene: [], listen: [], talk: [] });
  });

  it("sounds a gesture always, a loop only when due, and never when silenced", () => {
    expect(clipSoundDue(true, true, false)).toBe(true);
    expect(clipSoundDue(true, false, true)).toBe(true);
    expect(clipSoundDue(true, false, false)).toBe(false);
    expect(clipSoundDue(false, true, true)).toBe(false);
  });

  it("lets an idle stage play only with a character up, no gesture going, listening or idle", () => {
    expect(idleAllowed(true, false, "idle")).toBe(true);
    expect(idleAllowed(true, false, "listening")).toBe(true);
    expect(idleAllowed(true, false, "talking")).toBe(false);
    expect(idleAllowed(true, true, "idle")).toBe(false);
    expect(idleAllowed(false, false, "idle")).toBe(false);
  });
});
