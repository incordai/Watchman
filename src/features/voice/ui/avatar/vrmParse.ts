// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils, type VRM } from "@pixiv/three-vrm";
import {
  VRMAnimationLoaderPlugin,
  VRMLookAtQuaternionProxy,
  createVRMAnimationClip,
  type VRMAnimation,
} from "@pixiv/three-vrm-animation";
import { armMotion } from "../../model/avatar";

/*
 * A character and its clips from their bytes: no file reading here, so the same code draws the
 * character in voice mode (vrmLoad.ts reads the files with Tauri) and on the whiteboard (the board page
 * fetches them from its board server: whiteboard/board/boardCharacter.ts, bundled for the page by
 * scripts/stage-whiteboard.mjs).
 */

/**
 * The .vrm in `bytes`, ready to draw: trimmed, its skeletons combined, a VRM 0
 * turned to face the camera, never culled, with the gaze proxy clips drive.
 * Called by `loadCharacter` (vrmLoad.ts) and `mountBoardCharacter` (whiteboard/board/boardCharacter.ts);
 * calls GLTFLoader with VRMLoaderPlugin, VRMUtils.
 */
export async function parseCharacter(bytes: ArrayBuffer): Promise<VRM> {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser, { autoUpdateHumanBones: true }));
  const gltf = await loader.parseAsync(bytes, "");
  const vrm = gltf.userData.vrm as VRM | undefined;
  if (!vrm) throw new Error("That file is not a VRM character.");
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.combineSkeletons(gltf.scene);
  VRMUtils.rotateVRM0(vrm);
  vrm.scene.traverse((object) => {
    object.frustumCulled = false;
  });
  // A clip's gaze tracks drive this proxy; without it they are dropped (qor-avatar.jsx adds it too).
  if (vrm.lookAt) {
    const proxy = new VRMLookAtQuaternionProxy(vrm.lookAt);
    proxy.name = "lookAtQuaternionProxy";
    vrm.scene.add(proxy);
  }
  return vrm;
}

export type LoadedClip = { clip: THREE.AnimationClip; motion: number };

/**
 * The .vrma in `bytes` as a clip for `vrm`, with how much it moves the arms
 * (model/avatar.ts `armMotion`); null when the file holds no animation.
 * Called by `loadClip` (vrmLoad.ts) and `mountBoardCharacter` (whiteboard/board/boardCharacter.ts);
 * calls GLTFLoader with VRMAnimationLoaderPlugin, `createVRMAnimationClip`, `armMotion`.
 */
export async function parseClip(bytes: ArrayBuffer, vrm: VRM): Promise<LoadedClip | null> {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
  const gltf = await loader.parseAsync(bytes, "");
  const animation = (gltf.userData.vrmAnimations as VRMAnimation[] | undefined)?.[0];
  if (!animation) return null;
  return {
    clip: createVRMAnimationClip(animation, vrm),
    motion: armMotion(animation.humanoidTracks.rotation, animation.duration),
  };
}
