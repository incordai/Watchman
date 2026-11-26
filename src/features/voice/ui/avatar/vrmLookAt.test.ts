// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { newLookAt, stepLookAtValues, targetAngles } from "./vrmLookAt";

describe("the character's gaze", () => {
  it("looks ahead with no pointer, and toward the pointer within its reach", () => {
    expect(targetAngles({ pointerActive: false, pointerX: 1, pointerY: 1 })).toEqual({ yaw: 0, pitch: 0 });
    expect(targetAngles({ pointerActive: true, pointerX: 0.5, pointerY: -0.5 })).toEqual({ yaw: 11, pitch: -7 });
    expect(targetAngles({ pointerActive: true, pointerX: 9, pointerY: 9 })).toEqual({ yaw: 22, pitch: 14 });
  });

  it("turns toward the pointer smoothly, not in one jump, and keeps the eyes inside their range", () => {
    const state = { ...newLookAt(), pointerActive: true, pointerX: 1, pointerY: 1 };
    const first = stepLookAtValues(state, 0.016, true, () => 1);
    expect(state.yawDamped).toBeGreaterThan(0);
    expect(state.yawDamped).toBeLessThan(22);
    for (let i = 0; i < 600; i += 1) stepLookAtValues(state, 0.016, true, () => 1);
    expect(state.yawDamped).toBeCloseTo(22, 1);
    const settled = stepLookAtValues(state, 0.016, true, () => 1);
    expect(settled.headYawRad).toBeGreaterThan(first.headYawRad);
    expect(Math.abs(settled.eyeYawDeg)).toBeLessThanOrEqual(18);
    expect(Math.abs(settled.eyePitchDeg)).toBeLessThanOrEqual(12);
  });

  it("drops the darting glances and returns to centre while turned off (a dance or walk clip owns the head)", () => {
    const state = { ...newLookAt(), pointerActive: true, pointerX: 1, pointerY: 0, saccadeYaw: 3, saccadePitch: 2 };
    for (let i = 0; i < 600; i += 1) stepLookAtValues(state, 0.016, false);
    expect(state.saccadeYaw).toBe(0);
    expect(state.saccadePitch).toBe(0);
    expect(Math.abs(state.yawDamped)).toBeLessThan(0.01);
  });
});
