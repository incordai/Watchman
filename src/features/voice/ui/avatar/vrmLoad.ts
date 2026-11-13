import type * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils, type VRM } from "@pixiv/three-vrm";
import {
  VRMAnimationLoaderPlugin,
  VRMLookAtQuaternionProxy,
  createVRMAnimationClip,
  type VRMAnimation,
} from "@pixiv/three-vrm-animation";
import { listDir, readBinaryFile } from "../../../../platform/tauri/fs";
import { armMotion, scanAvatarFolder, withBundledClips } from "../../model/avatar";
import { logLoadFailed } from "./clipLog";

/** A file's bytes as one whole ArrayBuffer, copied only when the read gave a view into a larger one. */
async function bytesOf(path: string): Promise<ArrayBuffer> {
  const bytes = await readBinaryFile(path);
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes.buffer as ArrayBuffer)
    : (bytes.slice().buffer as ArrayBuffer);
}

/**
 * The .vrm at `path`, ready to draw: trimmed, its skeletons combined, a VRM 0
 * turned to face the camera, never culled, with the gaze proxy clips drive.
 * Called by `loadStage` (VrmAvatar.tsx); calls `readBinaryFile` (through
 * `bytesOf`), GLTFLoader with VRMLoaderPlugin, VRMUtils.
 */
export async function loadCharacter(path: string): Promise<VRM> {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser, { autoUpdateHumanBones: true }));
  const gltf = await loader.parseAsync(await bytesOf(path), "");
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
 * The .vrma at `path` as a clip for `vrm`, with how much it moves the arms
 * (model/avatar.ts `armMotion`); null when the file holds no animation.
 * Called by `createClipCache`; calls GLTFLoader with VRMAnimationLoaderPlugin,
 * `createVRMAnimationClip`, `armMotion`.
 */
async function loadClip(path: string, vrm: VRM): Promise<LoadedClip | null> {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
  const gltf = await loader.parseAsync(await bytesOf(path), "");
  const animation = (gltf.userData.vrmAnimations as VRMAnimation[] | undefined)?.[0];
  if (!animation) return null;
  return {
    clip: createVRMAnimationClip(animation, vrm),
    motion: armMotion(animation.humanoidTracks.rotation, animation.duration),
  };
}

/**
 * Every .vrma in the owner's folders and added files, once each, then the bundled ones (model/avatar.ts `withBundledClips`).
 * Called by `loadStage` (VrmAvatar.tsx); calls `scanAvatarFolder`, `withBundledClips`.
 */
export async function findClips(folders: string[], files: string[], bundled: string[]): Promise<string[]> {
  const found = await Promise.all(folders.map((folder) => scanAvatarFolder(folder, listDir)));
  return withBundledClips([...found.flat(), ...files], bundled);
}

/**
 * Each clip loaded once, on first ask; a clip that fails to load is null.
 * Called by `mountStage` (VrmAvatar.tsx); its `at` by `createClipPlayer` and
 * `loadClips`, its `clear` by `disposeStage`; calls `loadClip`.
 */
export function createClipCache() {
  const loaded = new Map<string, Promise<LoadedClip | null>>();
  return {
    at(path: string, model: VRM): Promise<LoadedClip | null> {
      if (!loaded.has(path)) {
        loaded.set(
          path,
          loadClip(path, model)
            .then((clip) => {
              if (!clip) logLoadFailed("clip", path, "it holds no animation");
              return clip;
            })
            .catch((error: unknown) => {
              // The character plays the clips that did load; the log says which one did not and why.
              logLoadFailed("clip", path, error);
              return null;
            }),
        );
      }
      return loaded.get(path)!;
    },
    clear() {
      loaded.clear();
    },
  };
}

export type ClipCache = ReturnType<typeof createClipCache>;
