// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  expressionForClip,
  expressionForReply,
  newFace,
  setExpression,
  stepBlink,
  stepExpressions,
  stepMouth,
} from "./vrmFace";
import { newLookAt, stepLookAtValues, targetAngles } from "./vrmLookAt";
import { canvasPointerNdc } from "./vrmTouch";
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
      { path: "/c/phone_scroll.vrma", motion: 1 },
    ],
  };
  const names = (phase: Parameters<typeof rotationPool>[2]) => rotationPool("thinking", pools, phase).map((c) => c.path);

  it("puts the fitting loop first and mixes in the working pool", () => {
    expect(names("reading")[0]).toBe("/c/laptop_read_stand.vrma");
    expect(names("reading")).toHaveLength(4);
    expect(names("editing")[0]).toBe("/c/laptop_type_stand.vrma");
    expect(names("testing")[0]).toBe("/c/laptop_type_stand.vrma");
    expect(names("web")[0]).toBe("/c/phone_scroll.vrma");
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
    poolLoadedClip(pools, "/c/floor_crosslegged.vrma", 1);
    poolLoadedClip(pools, "/c/idle_breathe.vrma", 1);
    poolLoadedClip(pools, "/c/stretch_yawn.vrma", 1);
    poolLoadedClip(pools, "/c/talk_base.vrma", 1);
    poolLoadedClip(pools, "/c/talk_explain.vrma", 1);
    poolLoadedClip(pools, "/c/laptop_take_out.vrma", 1);
    expect(pools.scene.map((c) => c.path)).toEqual(["/c/laptop_type_stand.vrma", "/c/floor_crosslegged.vrma", "/c/laptop_take_out.vrma"]);
    expect(pools.listen.map((c) => c.path)).toEqual(["/c/idle_breathe.vrma"]);
    // The talking stance loops while she speaks; its gestures play over it, one at a time (vrmGestures.ts).
    expect(pools.talk.map((c) => c.path)).toEqual(["/c/talk_base.vrma"]);
    // The stretch plays once at the end of a long turn (workGestures.ts), never in the general
    // rotation: as its only clip it looped all the time (the owner, 2026-11-11).
    expect(pools.general).toEqual([]);
  });

  it("with only the shipped clips, the general rotation is empty, so idle and talking rotate mixed idle poses", () => {
    const pools = newClipPools();
    for (const name of ["stretch_yawn", "cheer_jump", "victory", "idle_relaxed", "waiting", "idle_breathe", "laptop_type_stand"]) {
      poolLoadedClip(pools, `/c/${name}.vrma`, 1);
    }
    expect(pools.general).toEqual([]);
    expect(rotationPool("idle", pools).map((c) => c.path)).toEqual([
      "/c/stretch_yawn.vrma",
      "/c/idle_relaxed.vrma",
      "/c/waiting.vrma",
      "/c/idle_breathe.vrma",
    ]);
    // Without the talking stance (a character with clips of its own only), talking mixes idle poses too.
    expect(rotationPool("talking", pools).map((c) => c.path)).toEqual([
      "/c/stretch_yawn.vrma",
      "/c/idle_relaxed.vrma",
      "/c/waiting.vrma",
      "/c/idle_breathe.vrma",
    ]);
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
    expect(pools).toEqual({ general: [], working: [], fallback: [], scene: [], listen: [], talk: [], idle: [], dance: [] });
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

describe("facial expressions and blink coordination", () => {
  it("fades expressions in, decays back to neutral after their hold time, and pauses blinks", () => {
    const face = newFace(() => 0);
    setExpression(face, "happy", 1000, 100);
    expect(face.expression).toBe("happy");
    // Auto-blink pauses while a non-neutral expression is active.
    expect(stepBlink(face, 5)).toBeNull();
    expect(face.blinkPhase).toBe(-1);

    const w1 = { ...stepExpressions(face, 200) };
    expect(w1.happy).toBeGreaterThan(0);
    expect(w1.angry).toBe(0);

    // After duration expires, expression returns to neutral and weights ease down.
    const w2 = stepExpressions(face, 1200);
    expect(face.expression).toBe("neutral");
    expect(w2.happy).toBeLessThan(w1.happy);
  });

  it("defers a new expression while mid-blink until the eyes reopen", () => {
    const face = newFace(() => 0);
    // Trigger blink closure.
    stepBlink(face, 2);
    expect(face.blinkPhase).toBe(0);
    setExpression(face, "surprised", 2000, 500);
    expect(face.expression).toBe("neutral");
    expect(face.pendingExpression?.preset).toBe("surprised");

    // Finish the blink.
    stepBlink(face, 0.25);
    expect(face.blinkPhase).toBe(-1);
    expect(face.expression).toBe("surprised");
    expect(face.pendingExpression).toBeNull();
  });

  it("scales mouth opening slightly while an emotion expression is active", () => {
    const neutral = newFace(() => 0);
    const happy = newFace(() => 0);
    setExpression(happy, "happy", 2000, 1000);
    const mNeutral = stepMouth(neutral, true, () => 1, 1000);
    const mHappy = stepMouth(happy, true, () => 1, 1000);
    expect(mHappy).toBeCloseTo(mNeutral * 0.55);
  });

  it("maps clips and reply words to matching VRM facial expressions", () => {
    expect(expressionForClip("/clips/happy_pose.vrma")).toBe("happy");
    expect(expressionForClip("shake_no")).toBe("angry");
    expect(expressionForClip("asking_for_forgiveness")).toBe("sad");
    expect(expressionForClip("relax_pose")).toBe("relaxed");
    expect(expressionForReply("Done, all tests pass!")).toBe("happy");
    expect(expressionForReply("Sorry, I made a mistake.")).toBe("sad");
    expect(expressionForReply("Whoa, that is astonishing!")).toBe("surprised");
  });
});

describe("smooth LookAt and touch NDC helpers", () => {
  it("tracks pointer offsets smoothly within bounds and resets when disabled", () => {
    const lookAt = newLookAt();
    lookAt.pointerActive = true;
    lookAt.pointerX = 2; // clamped to 1
    lookAt.pointerY = -0.5;
    expect(targetAngles(lookAt)).toEqual({ yaw: 22, pitch: -7 });

    const step1 = stepLookAtValues(lookAt, 0.05, true, () => 0.5);
    expect(step1.eyeYawDeg).toBeGreaterThan(0);
    expect(step1.headYawRad).toBeGreaterThan(0);

    const disabled = stepLookAtValues(lookAt, 0.5, false, () => 0.5);
    expect(Math.abs(disabled.eyeYawDeg)).toBeLessThan(Math.abs(step1.eyeYawDeg));
  });

  it("converts canvas client coordinates to Three.js normalized device coordinates", () => {
    const canvas = { getBoundingClientRect: () => ({ left: 100, top: 50, width: 200, height: 400 }) };
    expect(canvasPointerNdc(canvas, 200, 250)).toEqual({ x: 0, y: 0 });
    expect(canvasPointerNdc(canvas, 100, 50)).toEqual({ x: -1, y: 1 });
    expect(canvasPointerNdc(canvas, 300, 450)).toEqual({ x: 1, y: -1 });
    expect(canvasPointerNdc({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }) }, 0, 0)).toBeNull();
  });
});
