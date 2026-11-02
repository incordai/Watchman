import { describe, expect, it } from "vitest";
import { newFace, stepBlink, stepMouth } from "./vrmFace";
import {
  clearClipPools,
  clipSoundDue,
  idleAllowed,
  newClipPools,
  poolLoadedClip,
  rotationPool,
} from "./vrmClips";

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

  it("plays the thinking clips while it thinks, else the general ones, else the fallbacks", () => {
    const pools = newClipPools();
    expect(rotationPool("thinking", pools)).toBe(pools.fallback);
    pools.general.push({ path: "g", motion: 1 });
    expect(rotationPool("thinking", pools)).toBe(pools.general);
    pools.working.push({ path: "w", motion: 1 });
    expect(rotationPool("thinking", pools)).toBe(pools.working);
    expect(rotationPool("talking", pools)).toBe(pools.general);
    clearClipPools(pools);
    expect(pools).toEqual({ general: [], working: [], fallback: [] });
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
