// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { GESTURE_CLIPS, SILENT_GESTURES } from "./gestures";
import {
  closestTouchArea,
  mapBoneToTouchArea,
  pickTouchReaction,
  TOUCH_REACTIONS,
  type TouchArea,
} from "./touchReactions";

describe("touch reactions model", () => {
  it("maps VRM humanoid bones to the six body touch zones", () => {
    expect(mapBoneToTouchArea("head")).toBe("head");
    expect(mapBoneToTouchArea("leftEye")).toBe("head");
    expect(mapBoneToTouchArea("leftUpperArm")).toBe("arm");
    expect(mapBoneToTouchArea("rightHand")).toBe("arm");
    expect(mapBoneToTouchArea("chest")).toBe("chest");
    expect(mapBoneToTouchArea("upperChest")).toBe("chest");
    expect(mapBoneToTouchArea("spine")).toBe("belly");
    expect(mapBoneToTouchArea("hips")).toBe("buttocks");
    expect(mapBoneToTouchArea("leftLowerLeg")).toBe("leg");
    expect(mapBoneToTouchArea("rightFoot")).toBe("leg");
    expect(mapBoneToTouchArea("unknownBone")).toBeNull();
  });

  it("picks the closest weighted bone zone for a 3D hit point", () => {
    const bones = [
      { bone: "head", pos: { x: 0, y: 1.5, z: 0 } },
      { bone: "chest", pos: { x: 0, y: 1.25, z: 0 } },
      { bone: "spine", pos: { x: 0, y: 1.05, z: 0 } },
      { bone: "hips", pos: { x: 0, y: 0.9, z: 0 } },
      { bone: "leftHand", pos: { x: -0.4, y: 0.95, z: 0 } },
      { bone: "leftLowerLeg", pos: { x: -0.1, y: 0.4, z: 0 } },
    ];
    // Equidistant between head (1.5) and chest (1.25): head weight beats chest.
    expect(closestTouchArea({ x: 0, y: 1.375, z: 0 }, bones)).toBe("head");
    // Upper chest near neck must still resolve to chest, not head.
    expect(closestTouchArea({ x: 0, y: 1.24, z: 0 }, [
      { bone: "neck", pos: { x: 0, y: 1.32, z: 0 } },
      { bone: "upperChest", pos: { x: 0, y: 1.23, z: 0 } },
      { bone: "head", pos: { x: 0, y: 1.48, z: 0 } },
    ])).toBe("chest");
    // Thigh near hips must resolve to leg, not buttocks.
    expect(closestTouchArea({ x: -0.09, y: 0.72, z: 0 }, [
      { bone: "hips", pos: { x: 0, y: 0.85, z: 0 } },
      { bone: "leftUpperLeg", pos: { x: -0.09, y: 0.76, z: 0 } },
    ])).toBe("leg");
    expect(closestTouchArea({ x: 0, y: 1.06, z: 0 }, bones)).toBe("belly");
    expect(closestTouchArea({ x: -0.38, y: 0.96, z: 0 }, bones)).toBe("arm");
    expect(closestTouchArea({ x: -0.1, y: 0.42, z: 0 }, bones)).toBe("leg");
    expect(closestTouchArea({ x: 0, y: 1, z: 0 }, [])).toBeNull();
  });

  it("ships valid gesture clips and plain spoken lines for every touch zone", () => {
    const areas: TouchArea[] = ["head", "arm", "leg", "chest", "belly", "buttocks"];
    for (const area of areas) {
      const reactions = TOUCH_REACTIONS[area];
      expect(reactions.length, area).toBeGreaterThanOrEqual(2);
      for (const reaction of reactions) {
        expect(reaction.clips.length, area).toBeGreaterThan(0);
        for (const clip of reaction.clips) {
          expect(GESTURE_CLIPS.has(clip) || SILENT_GESTURES.has(clip), `${area}:${clip}`).toBe(true);
        }
        expect(reaction.say, area).toMatch(/^[A-Z][^]*[.!?]$/);
        expect(reaction.say, area).not.toMatch(/(.)\1\1|\bh[ae]h[ae]\b/i);
      }
    }
  });

  it("rotates touch reactions without repeating the previous one back-to-back", () => {
    const first = TOUCH_REACTIONS.head[0]!;
    const picked = pickTouchReaction("head", first, () => 0);
    expect(picked).not.toBe(first);
    expect(TOUCH_REACTIONS.head).toContain(picked);
  });
});
