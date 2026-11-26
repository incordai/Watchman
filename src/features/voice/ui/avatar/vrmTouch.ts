// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import { closestTouchArea, TOUCH_BONES, type Point3, type TouchArea } from "../../model/touchReactions";

/*
 * 3D touch hit-testing for the VRoid character (adapted from lobe-vidol):
 * attaches an invisible head hitbox (since hair/accessories can extend past
 * the head bone) and raycasts pointer clicks onto the character mesh, mapping
 * the nearest humanoid bone to a body zone (`TouchArea`).
 */

const HEAD_HITBOX_SIZE = { x: 0.2, y: 0.25, z: 0.2 } as const;

export type TouchTarget = {
  hitbox: THREE.Mesh | null;
  update: () => void;
  dispose: () => void;
};

const hasThreeExport = (name: string) => Object.prototype.hasOwnProperty.call(THREE, name);

/** Attaches an invisible head hitbox to `vrm`'s head bone for reliable head-pat detection. */
export function createHeadHitbox(vrm: VRM): TouchTarget {
  if (!hasThreeExport("BoxGeometry") || !hasThreeExport("MeshBasicMaterial") || !hasThreeExport("Mesh")) {
    return { hitbox: null, update: () => undefined, dispose: () => undefined };
  }
  const headBone = vrm.humanoid?.getNormalizedBoneNode?.("head");
  if (!headBone || typeof headBone.add !== "function") {
    return { hitbox: null, update: () => undefined, dispose: () => undefined };
  }
  const geometry = new THREE.BoxGeometry(HEAD_HITBOX_SIZE.x, HEAD_HITBOX_SIZE.y, HEAD_HITBOX_SIZE.z);
  const material = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, visible: false, depthWrite: false });
  const hitbox = new THREE.Mesh(geometry, material);
  hitbox.name = "watchmanHeadHitbox";
  hitbox.position.set(0, HEAD_HITBOX_SIZE.y * 0.3, 0);
  headBone.add(hitbox);

  const scale = hasThreeExport("Vector3") ? new THREE.Vector3() : null;
  return {
    hitbox,
    update() {
      if (!scale || typeof headBone.getWorldScale !== "function") return;
      headBone.getWorldScale(scale);
      hitbox.scale.copy(scale);
    },
    dispose() {
      headBone.remove(hitbox);
      geometry.dispose();
      material.dispose();
    },
  };
}

/** Converts client coordinates on `canvas` into Three.js normalized device coordinates (-1..1). */
export function canvasPointerNdc(
  canvas: Pick<HTMLCanvasElement, "getBoundingClientRect">,
  clientX: number,
  clientY: number,
): { x: number; y: number } | null {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  return {
    x: ((clientX - rect.left) / rect.width) * 2 - 1,
    y: -((clientY - rect.top) / rect.height) * 2 + 1,
  };
}

/**
 * Raycasts a pointer click onto `vrm.scene` and returns the touched body zone,
 * or `null` when the click hit empty space around the character.
 */
export function hitTestCharacter(
  canvas: Pick<HTMLCanvasElement, "getBoundingClientRect">,
  clientX: number,
  clientY: number,
  camera: THREE.Camera,
  vrm: VRM,
  headHitbox: THREE.Mesh | null,
): TouchArea | null {
  if (!hasThreeExport("Raycaster") || !hasThreeExport("Vector2") || !hasThreeExport("Vector3")) {
    return null;
  }
  const ndc = canvasPointerNdc(canvas, clientX, clientY);
  if (!ndc) return null;

  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);
  const intersects = raycaster.intersectObject(vrm.scene, true);
  if (!intersects.length) return null;

  if (headHitbox && intersects.some((hit) => hit.object === headHitbox)) {
    return "head";
  }

  const hitPoint = intersects[0]!.point;
  const worldPos = new THREE.Vector3();
  const bones: Array<{ bone: string; pos: Point3 }> = [];
  for (const bone of TOUCH_BONES) {
    const node = vrm.humanoid?.getNormalizedBoneNode?.(bone as VRMHumanBoneName);
    if (!node || typeof node.getWorldPosition !== "function") continue;
    node.getWorldPosition(worldPos);
    bones.push({ bone, pos: { x: worldPos.x, y: worldPos.y, z: worldPos.z } });
  }
  return closestTouchArea({ x: hitPoint.x, y: hitPoint.y, z: hitPoint.z }, bones);
}
