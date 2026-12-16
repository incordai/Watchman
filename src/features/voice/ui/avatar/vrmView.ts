// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import { fullBodyView, type Bounds } from "../../model/avatar";

/** A narrow field of view: little perspective, so the feet and the head show at true size. */
export const FOV = 22;

/** Before a character loads: a person of about 1.6 m, so the first frame is not empty space. */
export const PLACEHOLDER: Bounds = { min: { x: -0.3, y: 0, z: -0.2 }, max: { x: 0.3, y: 1.6, z: 0.2 } };

/**
 * Arms down, for a character with no clip to stand in (the rest pose is a T).
 * Called by `restBounds` and `createClipPlayer`'s stand (VrmAvatar.tsx); calls nothing.
 */
export function restPose(vrm: VRM) {
  vrm.humanoid.resetNormalizedPose();
  const left = vrm.humanoid.getNormalizedBoneNode("leftUpperArm");
  const right = vrm.humanoid.getNormalizedBoneNode("rightUpperArm");
  if (left) left.rotation.z = -1.2;
  if (right) right.rotation.z = 1.2;
}

/**
 * The character's own bounds, standing at rest (arms down): the skinned
 * meshes as posed, so the hair, the shoes and a long skirt count.
 * Called by `placeModel` (VrmAvatar.tsx); calls `restPose`.
 */
export function restBounds(vrm: VRM): Bounds {
  restPose(vrm);
  vrm.update(0);
  vrm.scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(vrm.scene, true);
  return { min: box.min, max: box.max };
}

/**
 * Aims the camera so the whole character shows, its feet on the canvas's bottom edge (model/avatar.ts `fullBodyView`).
 * Called by `createStageView`'s fit and `placeModel` (VrmAvatar.tsx); calls `fullBodyView`.
 */
export function frame(camera: THREE.PerspectiveCamera, bounds: Bounds) {
  const view = fullBodyView(bounds, camera.aspect, FOV);
  camera.position.set(view.position.x, view.position.y, view.position.z);
  camera.lookAt(view.target.x, view.target.y, view.target.z);
  camera.far = view.position.z - bounds.min.z + 10;
  camera.updateProjectionMatrix();
}

/**
 * Shows the character once its first pose is on, so the T-pose never flashes.
 * Called by `createClipPlayer` (VrmAvatar.tsx); calls nothing.
 */
export function reveal(model: VRM, mixer: THREE.AnimationMixer | null) {
  if (model.scene.visible) return;
  mixer?.update(0.001);
  model.update(0.001);
  model.scene.visible = true;
}

/**
 * The see-through renderer, scene, lit, and camera on `canvas`, sized to the
 * canvas (or its parent) now and whenever it resizes, framing `bounds()`.
 * Called by `mountStage` (VrmAvatar.tsx); calls `frame`.
 */
export function createStageView(canvas: HTMLCanvasElement, bounds: () => Bounds) {
  // See-through: no clear colour, so the app or the desktop shows around the character.
  // Request low-power GPU and cap pixel ratio at 1.5x so Retina WKWebView stays cool on 8 GB laptops.
  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    premultipliedAlpha: true,
    powerPreference: "low-power",
  });
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  scene.background = null;
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 20);
  const light = new THREE.DirectionalLight(0xffffff, Math.PI);
  light.position.set(1, 1, 1).normalize();
  scene.add(light);
  scene.add(new THREE.AmbientLight(0xffffff, 0.6));

  const fit = () => {
    const width = canvas.clientWidth || canvas.parentElement?.clientWidth || 1;
    const height = canvas.clientHeight || canvas.parentElement?.clientHeight || 1;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    frame(camera, bounds());
  };
  fit();
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
  observer?.observe(canvas);
  return { renderer, scene, camera, observer };
}

export type StageView = ReturnType<typeof createStageView>;
