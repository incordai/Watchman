// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import { describe, expect, it } from "vitest";
import { canvasPointerNdc, createHeadHitbox, hitTestCharacter } from "./vrmTouch";

const canvas = (left: number, top: number, width: number, height: number) => ({
  getBoundingClientRect: () => ({ left, top, width, height }) as DOMRect,
});

function makeMockVrm(): VRM {
  const scene = new THREE.Group();
  const makeBone = (name: string, parent: THREE.Object3D, x: number, y: number, z: number) => {
    const node = new THREE.Group();
    node.name = name;
    node.position.set(x, y, z);
    parent.add(node);
    return node;
  };
  const hips = makeBone("hips", scene, 0, 0.85, 0);
  const spine = makeBone("spine", hips, 0, 0.12, 0);
  const chest = makeBone("chest", spine, 0, 0.14, 0);
  const upperChest = makeBone("upperChest", chest, 0, 0.14, 0);
  const neck = makeBone("neck", upperChest, 0, 0.12, 0);
  const head = makeBone("head", neck, 0, 0.08, 0);
  const leftUpperArm = makeBone("leftUpperArm", upperChest, 0.15, 0.08, 0);
  const leftLowerArm = makeBone("leftLowerArm", leftUpperArm, 0.24, 0, 0);
  const leftHand = makeBone("leftHand", leftLowerArm, 0.22, 0, 0);
  const rightUpperArm = makeBone("rightUpperArm", upperChest, -0.15, 0.08, 0);
  const rightLowerArm = makeBone("rightLowerArm", rightUpperArm, -0.24, 0, 0);
  const rightHand = makeBone("rightHand", rightLowerArm, -0.22, 0, 0);
  const leftUpperLeg = makeBone("leftUpperLeg", hips, 0.09, -0.05, 0);
  const leftLowerLeg = makeBone("leftLowerLeg", leftUpperLeg, 0, -0.38, 0);
  const leftFoot = makeBone("leftFoot", leftLowerLeg, 0, -0.36, 0);
  const rightUpperLeg = makeBone("rightUpperLeg", hips, -0.09, -0.05, 0);
  const rightLowerLeg = makeBone("rightLowerLeg", rightUpperLeg, 0, -0.38, 0);
  const rightFoot = makeBone("rightFoot", rightLowerLeg, 0, -0.36, 0);

  const map: Partial<Record<VRMHumanBoneName, THREE.Object3D>> = {
    hips,
    spine,
    chest,
    upperChest,
    neck,
    head,
    leftUpperArm,
    leftLowerArm,
    leftHand,
    rightUpperArm,
    rightLowerArm,
    rightHand,
    leftUpperLeg,
    leftLowerLeg,
    leftFoot,
    rightUpperLeg,
    rightLowerLeg,
    rightFoot,
  };
  scene.updateMatrixWorld(true);
  return {
    scene,
    humanoid: {
      getNormalizedBoneNode: (name: VRMHumanBoneName) => map[name] ?? null,
    },
  } as unknown as VRM;
}

describe("touching the character", () => {
  it("maps a click on the stage to the -1..1 square, with up positive", () => {
    const stage = canvas(100, 50, 200, 100);
    expect(canvasPointerNdc(stage, 100, 50)).toEqual({ x: -1, y: 1 });
    expect(canvasPointerNdc(stage, 300, 150)).toEqual({ x: 1, y: -1 });
    expect(canvasPointerNdc(stage, 200, 100)).toEqual({ x: 0, y: 0 });
  });

  it("takes no click while the stage has no size (hidden or not laid out)", () => {
    expect(canvasPointerNdc(canvas(0, 0, 0, 100), 10, 10)).toBeNull();
    expect(canvasPointerNdc(canvas(0, 0, 100, 0), 10, 10)).toBeNull();
  });

  it("hits every body zone directly rather than defaulting to head", () => {
    const vrm = makeMockVrm();
    const touch = createHeadHitbox(vrm);
    const camera = new THREE.PerspectiveCamera(22, 1, 0.1, 20);
    camera.position.set(0, 0.85, 4);
    camera.lookAt(0, 0.85, 0);
    camera.updateMatrixWorld(true);
    const stage = canvas(0, 0, 200, 200);

    const projectClick = (x: number, y: number, z: number) => {
      const p = new THREE.Vector3(x, y, z).project(camera);
      return {
        clientX: ((p.x + 1) / 2) * 200,
        clientY: ((1 - p.y) / 2) * 200,
      };
    };

    const headClick = projectClick(0, 1.56, 0);
    expect(hitTestCharacter(stage, headClick.clientX, headClick.clientY, camera, vrm, touch)).toBe("head");

    const chestClick = projectClick(0, 1.29, 0);
    expect(hitTestCharacter(stage, chestClick.clientX, chestClick.clientY, camera, vrm, touch)).toBe("chest");

    const bellyClick = projectClick(0, 1.02, 0);
    expect(hitTestCharacter(stage, bellyClick.clientX, bellyClick.clientY, camera, vrm, touch)).toBe("belly");

    const hipClick = projectClick(0, 0.85, 0);
    expect(hitTestCharacter(stage, hipClick.clientX, hipClick.clientY, camera, vrm, touch)).toBe("buttocks");

    const armClick = projectClick(0.39, 1.33, 0);
    expect(hitTestCharacter(stage, armClick.clientX, armClick.clientY, camera, vrm, touch)).toBe("arm");

    const legClick = projectClick(0.09, 0.45, 0);
    expect(hitTestCharacter(stage, legClick.clientX, legClick.clientY, camera, vrm, touch)).toBe("leg");

    const missClick = projectClick(1.2, 1.5, 0);
    expect(hitTestCharacter(stage, missClick.clientX, missClick.clientY, camera, vrm, touch)).toBeNull();

    touch.dispose();
  });
});
