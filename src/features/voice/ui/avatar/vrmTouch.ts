// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import { closestTouchArea, TOUCH_BONES, type Point3, type TouchArea } from "../../model/touchReactions";

/*
 * 3D touch hit-testing for the VRoid character: attaches invisible hitboxes to
 * each mapped humanoid bone segment (head, chest, belly, hips/buttocks, arms,
 * and legs) so animated skinned meshes never fail raycasting in WebViews, and
 * resolves the closest intersected body zone along the pointer ray.
 */

type HitboxSpec = {
  bone: VRMHumanBoneName;
  area: TouchArea;
  size: readonly [number, number, number];
  offset?: readonly [number, number, number];
  /** Child bone used to span limb/torso segments cleanly in normalized bone space. */
  childBone?: VRMHumanBoneName;
};

const BODY_HITBOX_SPECS: readonly HitboxSpec[] = [
  { bone: "head", area: "head", size: [0.22, 0.22, 0.22], offset: [0, 0.11, 0] },
  { bone: "upperChest", area: "chest", size: [0.28, 0.17, 0.22], offset: [0, 0.04, 0] },
  { bone: "chest", area: "chest", size: [0.26, 0.16, 0.21], offset: [0, 0.05, 0] },
  { bone: "spine", area: "belly", size: [0.25, 0.16, 0.21], offset: [0, 0.05, 0] },
  { bone: "hips", area: "buttocks", size: [0.29, 0.16, 0.23], offset: [0, 0.0, 0] },
  { bone: "leftUpperArm", area: "arm", size: [0.12, 0.12, 0.12], childBone: "leftLowerArm" },
  { bone: "leftLowerArm", area: "arm", size: [0.11, 0.11, 0.11], childBone: "leftHand" },
  { bone: "leftHand", area: "arm", size: [0.12, 0.11, 0.12], offset: [0.05, 0, 0] },
  { bone: "rightUpperArm", area: "arm", size: [0.12, 0.12, 0.12], childBone: "rightLowerArm" },
  { bone: "rightLowerArm", area: "arm", size: [0.11, 0.11, 0.11], childBone: "rightHand" },
  { bone: "rightHand", area: "arm", size: [0.12, 0.11, 0.12], offset: [-0.05, 0, 0] },
  { bone: "leftUpperLeg", area: "leg", size: [0.16, 0.16, 0.16], childBone: "leftLowerLeg" },
  { bone: "leftLowerLeg", area: "leg", size: [0.14, 0.14, 0.14], childBone: "leftFoot" },
  { bone: "leftFoot", area: "leg", size: [0.14, 0.12, 0.20], offset: [0, -0.02, 0.04] },
  { bone: "rightUpperLeg", area: "leg", size: [0.16, 0.16, 0.16], childBone: "rightLowerLeg" },
  { bone: "rightLowerLeg", area: "leg", size: [0.14, 0.14, 0.14], childBone: "rightFoot" },
  { bone: "rightFoot", area: "leg", size: [0.14, 0.12, 0.20], offset: [0, -0.02, 0.04] },
];

export type TouchTarget = {
  hitbox: THREE.Mesh | null;
  hitboxes: readonly THREE.Mesh[];
  update: () => void;
  dispose: () => void;
};

const hasThreeExport = (name: string) => Object.prototype.hasOwnProperty.call(THREE, name);

function buildColliderForSpec(
  vrm: VRM,
  spec: HitboxSpec,
  sharedMaterial: THREE.Material,
): { parent: THREE.Object3D; mesh: THREE.Mesh; geometry: THREE.BufferGeometry } | null {
  const parent = vrm.humanoid?.getNormalizedBoneNode?.(spec.bone);
  if (!parent || typeof parent.add !== "function") return null;

  const [sx, sy, sz] = spec.size;
  let boxW = sx;
  let boxH = sy;
  let boxD = sz;
  let ox = spec.offset?.[0] ?? 0;
  let oy = spec.offset?.[1] ?? 0;
  let oz = spec.offset?.[2] ?? 0;
  let quat: THREE.Quaternion | null = null;

  if (spec.childBone) {
    const child = vrm.humanoid?.getNormalizedBoneNode?.(spec.childBone);
    if (child && child.parent === parent && typeof child.position?.length === "function") {
      const len = child.position.length();
      if (len > 0.02) {
        ox = child.position.x * 0.5;
        oy = child.position.y * 0.5;
        oz = child.position.z * 0.5;
        boxH = Math.max(sy, len);
        if (hasThreeExport("Quaternion") && hasThreeExport("Vector3")) {
          const dir = child.position.clone().normalize();
          quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
        }
      }
    }
  }

  const geometry = new THREE.BoxGeometry(boxW, boxH, boxD);
  const mesh = new THREE.Mesh(geometry, sharedMaterial);
  mesh.name = `watchmanTouch_${spec.bone}`;
  mesh.userData.touchArea = spec.area;
  mesh.userData.isTouchHitbox = true;
  mesh.position.set(ox, oy, oz);
  if (quat) mesh.quaternion.copy(quat);
  parent.add(mesh);
  return { parent, mesh, geometry };
}

/** Attaches invisible body-part hitboxes across `vrm`'s humanoid bones for reliable touch detection. */
export function createHeadHitbox(vrm: VRM): TouchTarget {
  if (!hasThreeExport("BoxGeometry") || !hasThreeExport("MeshBasicMaterial") || !hasThreeExport("Mesh")) {
    return { hitbox: null, hitboxes: [], update: () => undefined, dispose: () => undefined };
  }
  const material = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, visible: false, depthWrite: false });
  const attached: Array<{ parent: THREE.Object3D; mesh: THREE.Mesh; geometry: THREE.BufferGeometry }> = [];
  for (const spec of BODY_HITBOX_SPECS) {
    const item = buildColliderForSpec(vrm, spec, material);
    if (item) attached.push(item);
  }
  if (!attached.length) {
    material.dispose();
    return { hitbox: null, hitboxes: [], update: () => undefined, dispose: () => undefined };
  }

  const hitboxes = attached.map((a) => a.mesh);
  const headMesh = hitboxes.find((m) => m.userData.touchArea === "head") ?? null;

  return {
    hitbox: headMesh,
    hitboxes,
    update() {
      // Child meshes inherit their normalized bone's world transform cleanly on `updateMatrixWorld`.
    },
    dispose() {
      for (const item of attached) {
        item.parent.remove(item.mesh);
        item.geometry.dispose();
      }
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

function isTouchTarget(value: TouchTarget | THREE.Mesh | null): value is TouchTarget {
  return value !== null && "hitboxes" in value && Array.isArray(value.hitboxes);
}

/**
 * Raycasts a pointer click onto `vrm.scene` and attached body hitboxes, returning
 * the closest touched body zone or `null` when the pointer clicked empty space.
 */
export function hitTestCharacter(
  canvas: Pick<HTMLCanvasElement, "getBoundingClientRect">,
  clientX: number,
  clientY: number,
  camera: THREE.Camera,
  vrm: VRM,
  touchTarget: TouchTarget | THREE.Mesh | null,
): TouchArea | null {
  if (!hasThreeExport("Raycaster") || !hasThreeExport("Vector2") || !hasThreeExport("Vector3")) {
    return null;
  }
  const ndc = canvasPointerNdc(canvas, clientX, clientY);
  if (!ndc) return null;

  camera.updateMatrixWorld?.(true);
  vrm.scene.updateMatrixWorld?.(true);

  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);

  const hitboxes = isTouchTarget(touchTarget)
    ? touchTarget.hitboxes
    : touchTarget
      ? [touchTarget]
      : [];

  // Prefer attached bone-segment hitboxes (sorted closest-first by Three's Raycaster)
  // because SkinnedMesh raycasting drifts from bind-pose bounds during clips.
  if (hitboxes.length) {
    const colliderHits = raycaster.intersectObjects([...hitboxes], false);
    if (colliderHits.length) {
      const closest = colliderHits[0]!;
      const directArea = closest.object.userData?.touchArea as TouchArea | undefined;
      if (directArea) return directArea;
      if (!isTouchTarget(touchTarget) && touchTarget && closest.object === touchTarget) {
        return "head";
      }
    }
  }

  const intersects = raycaster.intersectObject(vrm.scene, true);
  if (!intersects.length) return null;

  const closest = intersects[0]!;
  const areaFromHit = closest.object.userData?.touchArea as TouchArea | undefined;
  if (areaFromHit) return areaFromHit;

  const hitPoint = closest.point;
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
