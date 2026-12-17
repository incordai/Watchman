// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { HeadNodShakeDetector } from "./mediapipeHeadGesture";

describe("HeadNodShakeDetector — on-device Head Nod (Yes) & Head Shake (No)", () => {
  it("detects a clear Left-Right-Left head shake as Shake_No and enforces cooldown", () => {
    const det = new HeadNodShakeDetector();
    const seq = [0, -0.18, 0.19, -0.17, 0.05];
    const fired: string[] = [];
    seq.forEach((yaw, i) => {
      const g = det.update({ yaw, pitch: 0.01 }, 1000 + i * 160);
      if (g) fired.push(g);
    });
    expect(fired).toEqual(["Shake_No"]);

    // Immediate second shake inside cooldown window should NOT double-fire
    const firedDuringCooldown: string[] = [];
    seq.forEach((yaw, i) => {
      const g = det.update({ yaw, pitch: 0.01 }, 1850 + i * 100);
      if (g) firedDuringCooldown.push(g);
    });
    expect(firedDuringCooldown).toEqual([]);
  });

  it("detects a clear Down-Up-Down head nod as Nod_Yes", () => {
    const det = new HeadNodShakeDetector();
    const seq = [0, 0.14, -0.12, 0.13, -0.02];
    const fired: string[] = [];
    seq.forEach((pitch, i) => {
      const g = det.update({ yaw: 0.01, pitch }, 3000 + i * 160);
      if (g) fired.push(g);
    });
    expect(fired).toEqual(["Nod_Yes"]);
  });

  it("ignores slow one-way head turns and micro jitter", () => {
    const det = new HeadNodShakeDetector();
    const oneWay = [0, 0.06, 0.14, 0.22, 0.28, 0.30];
    const fired: string[] = [];
    oneWay.forEach((yaw, i) => {
      const g = det.update({ yaw, pitch: 0 }, 5000 + i * 160);
      if (g) fired.push(g);
    });
    expect(fired).toEqual([]);
  });
});
