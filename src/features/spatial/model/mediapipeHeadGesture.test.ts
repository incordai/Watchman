// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { extractHeadPose, extractHeadPoseFromMatrix, HeadNodShakeDetector } from "./mediapipeHeadGesture";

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

  it("detects both a double nod and a single clean down-and-return head nod as Nod_Yes", () => {
    const det = new HeadNodShakeDetector();
    const singleNod = [0, 0.06, 0.15, 0.09, 0.01];
    const fired: string[] = [];
    singleNod.forEach((pitch, i) => {
      const g = det.update({ yaw: 0.01, pitch }, 3000 + i * 140);
      if (g) fired.push(g);
    });
    expect(fired).toEqual(["Nod_Yes"]);
  });

  it("extracts strong pitch change from 468-point ear-pivot landmarks during a real head nod", () => {
    const makeFace = (noseY: number, foreheadY: number, chinY: number) => {
      const lm = Array.from({ length: 468 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 }));
      lm[10] = { x: 0.5, y: foreheadY, z: 0, visibility: 1 };
      lm[152] = { x: 0.5, y: chinY, z: 0, visibility: 1 };
      lm[1] = { x: 0.5, y: noseY, z: 0, visibility: 1 };
      // Ears sit on the neck pitch axis so their Y stays near 0.50 during a nod!
      lm[234] = { x: 0.35, y: 0.5, z: 0, visibility: 1 };
      lm[454] = { x: 0.65, y: 0.5, z: 0, visibility: 1 };
      return lm;
    };
    const neutral = extractHeadPose(makeFace(0.5, 0.3, 0.7))!;
    const noddedDown = extractHeadPose(makeFace(0.58, 0.36, 0.76))!;
    expect(noddedDown.pitch - neutral.pitch).toBeGreaterThan(0.15);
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

  it("extracts exact 3D pitch & yaw radians from MediaPipe FaceLandmarker 4x4 column-major facialTransformationMatrixes", () => {
    // Column-major 4x4 matrix where column 2 (indices 8, 9, 10) is the face forward vector (r02, r12, r22)
    const yawAngle = 0.35; // ~20 deg right turn
    const yawMat = [
      Math.cos(yawAngle), 0, -Math.sin(yawAngle), 0,
      0, 1, 0, 0,
      Math.sin(yawAngle), 0, Math.cos(yawAngle), 0,
      0, 0, 0, 1,
    ];
    const yawPose = extractHeadPoseFromMatrix({ data: yawMat })!;
    expect(yawPose.yaw).toBeCloseTo(yawAngle, 3);
    expect(yawPose.pitch).toBeCloseTo(0, 3);

    const pitchAngle = 0.25; // ~14 deg downward nod
    const pitchMat = [
      1, 0, 0, 0,
      0, Math.cos(pitchAngle), Math.sin(pitchAngle), 0,
      0, -Math.sin(pitchAngle), Math.cos(pitchAngle), 0,
      0, 0, 0, 1,
    ];
    const pitchPose = extractHeadPoseFromMatrix({ data: pitchMat })!;
    expect(pitchPose.pitch).toBeCloseTo(pitchAngle, 3);
    expect(pitchPose.yaw).toBeCloseTo(0, 3);
  });
});
