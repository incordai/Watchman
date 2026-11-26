// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import * as THREE from "three";
import { VRMUtils, type VRM } from "@pixiv/three-vrm";
import { clipRotation, type Bounds, type ClipRole } from "../../voice/model/avatar";
import { MOMENT_CLIPS, type Side } from "../../voice/model/gestures";
import { parseCharacter, parseClip, type LoadedClip } from "../../voice/ui/avatar/vrmParse";
import { createStageView, frame, PLACEHOLDER, restBounds, restPose, reveal } from "../../voice/ui/avatar/vrmView";
import { newFace, stepBlink, stepMouth } from "../../voice/ui/avatar/vrmFace";
import { clipTravel, idlePosePool, newClipPools, poolLoadedClip, rotationPool, walkOffset } from "../../voice/ui/avatar/vrmClips";
import { createGestureQueue } from "../../voice/ui/avatar/vrmGestures";

/*
 * THE VOICE CHARACTER ON THE WHITEBOARD, IN 3-D (the owner, 2026-11-17: the board shows the SAME 3-D character as
 * Watchman while hands-free speaks in Whiteboard mode, not only its picture). The board is a page in a child webview
 * that Watchman's own drawing cannot cover, so the page draws the character itself, with Watchman's own code: the
 * character and clips parsed as voice mode parses them (voice/ui/avatar/vrmParse.ts), the same renderer and camera
 * (vrmView.ts), the same blink and mouth (vrmFace.ts), the same gesture queue (vrmGestures.ts) and the same talking
 * clips (vrmClips.ts `rotationPool`, model/avatar.ts `clipRotation`).
 *
 * It arrives as in voice mode (the owner, 2026-11-17: "exactly as in Watchman's voice mode, same clips and order"):
 * VrmAvatar.tsx `walkIn`, the arrive clip from the side it stands on (the lower right, as voice mode's figure on a
 * desktop) and then the greeting, each whole and once, and only then its talking clips. Once per stage: shown again
 * for the next sentence, it is already there. Voice mode's idle stages, reply gestures, walk-off and desk and floor
 * scenes stay in voice mode: the board has none of their props, and the character is there only while the voice speaks.
 *
 * Bundled with three.js and three-vrm into the board page's vendor/character.js by scripts/stage-whiteboard.mjs
 * (stage-whiteboard-lib.mjs ENTRIES.character); the page (debug-board-server/page/app.js `startFigure`) imports it
 * lazily as "watchman-character" and passes the files the board server serves (`/api/voice/character`,
 * `/api/voice/clip/N`, lib/board-api.js), which are the very files Watchman's voice mode draws (Watchman posts their
 * paths: whiteboard/model/boardVoice.ts). The board has no voice level, so the mouth follows `spokenLevel`.
 */

/** The cross-fade between two clips, in seconds, as voice mode's (VrmAvatar.tsx FADE). */
const FADE = 0.5;
/** Where the figure stands on the board: the lower right, as voice mode's on a desktop (VoiceMode.tsx side="right"). */
const SIDE: Side = "right";
/** A clip that moves the hips farther than this, in metres, is a walk: the camera takes in where it starts. */
const WALK_M = 0.3;

/**
 * What the camera frames for a walk-in (the owner, 2026-11-17: the whole walk shows): the character at rest, `rest`,
 * and the same body where its walk starts, `reach` metres from its place. The page's box for the figure is wide enough
 * for the shipped walk (index.html .wbv-stand; boardCharacter.test.ts checks the two together), so the character enters
 * at the box's right edge, beside the subtitle, and ends standing at its left, at its usual size.
 * Called by `mountBoardCharacter`'s play; calls nothing.
 */
export function walkFrame(rest: Bounds, reach: { x: number; z: number }): Bounds {
  return {
    min: { x: Math.min(rest.min.x, rest.min.x + reach.x), y: rest.min.y, z: Math.min(rest.min.z, rest.min.z + reach.z) },
    max: { x: Math.max(rest.max.x, rest.max.x + reach.x), y: rest.max.y, z: Math.max(rest.max.z, rest.max.z + reach.z) },
  };
}

/** The files of the character Watchman's voice mode shows: the .vrm, and each clip by its key "N/name.vrma". */
export type BoardCharacterFiles = {
  character: () => Promise<ArrayBuffer>;
  clips: readonly string[];
  clip: (key: string) => Promise<ArrayBuffer>;
};

export type BoardCharacter = {
  /** The voice is speaking now: the mouth moves and the talking clips play. */
  speaking: (on: boolean) => void;
  /** The character is on screen: nothing is drawn while it is not. */
  show: (on: boolean) => void;
  dispose: () => void;
};

/**
 * How loud the voice is at `seconds`, 0..1, as the mouth reads it: two rates beating, so it opens and shuts unevenly
 * like syllables (model/avatar.ts `mouthOpen` moves the same way for a voice it cannot hear). The board hears nothing;
 * Watchman posts only that the voice speaks.
 */
export function spokenLevel(seconds: number): number {
  const flap = Math.abs(Math.sin(seconds * 9.5)) * (0.55 + 0.45 * Math.abs(Math.sin(seconds * 2.3)));
  return Math.min(1, flap * 0.6);
}

/**
 * The character on `canvas`: loaded from `files`, hidden until its first clip's pose is on, walking in and greeting,
 * then its talking clips, its mouth moving while the voice speaks. Called by the board page (app.js `startFigure`);
 * calls `createStageView`, `parseCharacter`, `parseClip`, `createGestureQueue`, `clipRotation`, `stepMouth`,
 * `stepBlink`.
 */
export function mountBoardCharacter(
  canvas: HTMLCanvasElement,
  files: BoardCharacterFiles,
  events: { onReady?: () => void; onError?: (message: string) => void } = {},
): BoardCharacter {
  let disposed = false;
  let vrm: VRM | null = null;
  let mixer: THREE.AnimationMixer | null = null;
  let bounds = PLACEHOLDER;
  let speaking = false;
  let shown = true;
  let announced = false;
  let raf = 0;
  /** Seconds the stage has run: the mouth's clock. */
  let elapsed = 0;
  const face = newFace();
  const clock = new THREE.Clock();
  const view = createStageView(canvas, () => bounds);
  const pools = newClipPools();

  // Each clip fetched and parsed once, on first ask (a gesture asks before the rest have loaded); null when it fails.
  const cache = new Map<string, Promise<LoadedClip | null>>();
  const clipAt = (key: string, model: VRM): Promise<LoadedClip | null> => {
    if (!cache.has(key)) {
      cache.set(key, files.clip(key).then((bytes) => parseClip(bytes, model)).catch((error: unknown) => {
        console.warn(`[board] the clip ${key} did not load`, error);
        return null;
      }));
    }
    return cache.get(key)!;
  };

  // One clip at a time, cross-faded: on a loop, or whole and once holding its last frame (a gesture); "" stands it at
  // rest (VrmAvatar.tsx createClipPlayer). True when the clip started.
  let current: THREE.AnimationAction | null = null;
  let wanted = "";
  /** Its bounds standing at rest; and whether the camera already takes in its walk-in (`walkFrame`). */
  let rest = PLACEHOLDER;
  let walkFramed = false;
  const stand = (model: VRM) => {
    mixer?.stopAllAction();
    current = null;
    model.scene.position.set(0, 0, 0);
    restPose(model);
    reveal(model, mixer);
    return false;
  };
  const play = async (key: string, once = false): Promise<boolean> => {
    wanted = key;
    const model = vrm;
    if (!model || !mixer) return false;
    if (!key) return stand(model);
    const got = await clipAt(key, model);
    if (disposed || wanted !== key || !mixer) return false;
    if (!got) return current ? false : stand(model);
    const next = mixer.clipAction(got.clip);
    if (next === current && !once) return true;
    // The walk-in: the camera takes in where it starts, before its first frame shows, and keeps that frame after.
    const travel = once && !walkFramed ? clipTravel(got.clip) : null;
    if (travel && Math.hypot(travel.x, travel.z) > WALK_M) {
      walkFramed = true;
      const moved = walkOffset(travel, model.scene.rotation.y, 1);
      bounds = walkFrame(rest, { x: -moved.x, z: -moved.z });
      frame(view.camera, bounds);
    }
    if (once) {
      next.setLoop(THREE.LoopOnce, 1);
      next.clampWhenFinished = true;
    } else {
      next.setLoop(THREE.LoopRepeat, Infinity);
    }
    next.reset().play();
    model.scene.position.set(0, 0, 0);
    if (current && current !== next) current.crossFadeTo(next, FADE, true);
    current = next;
    reveal(model, mixer);
    return true;
  };

  const role = (): ClipRole => (speaking ? "talking" : "idle");
  const rotation = clipRotation({
    clips: () => rotationPool(role(), pools),
    idleClips: () => idlePosePool(pools),
    play: (key) => void play(key),
  });
  const gestures = createGestureQueue({
    play: (key, once) => play(key, once),
    current: () => current,
    stopRotation: () => rotation.stop(),
    applyPose: () => applyPose(),
    onRestore: () => {
      if (!vrm || !shown || gestures.busy()) return;
      rotation.resumeAfterGesture();
    },
    disposed: () => disposed,
  });
  // The talking (or idle) clips, unless a gesture plays; nothing while hidden.
  const applyPose = () => {
    if (!vrm || !shown || gestures.busy()) return;
    rotation.setRole(role());
  };

  const tick = () => {
    raf = requestAnimationFrame(tick);
    const delta = Math.min(clock.getDelta(), 0.1);
    elapsed += delta;
    if (vrm) {
      const mouth = stepMouth(face, speaking, () => spokenLevel(elapsed), elapsed * 1000);
      vrm.expressionManager?.setValue("aa", mouth);
      const closed = stepBlink(face, delta);
      if (closed !== null) vrm.expressionManager?.setValue("blink", closed);
      mixer?.update(delta);
      vrm.update(delta);
    }
    view.renderer.render(view.scene, view.camera);
    if (vrm?.scene.visible && !announced) {
      announced = true;
      events.onReady?.();
    }
  };
  const startFrames = () => {
    if (raf === 0 && !disposed) raf = requestAnimationFrame(tick);
  };
  const stopFrames = () => {
    if (raf !== 0) cancelAnimationFrame(raf);
    raf = 0;
  };

  const load = async () => {
    try {
      const model = await parseCharacter(await files.character());
      if (disposed) {
        VRMUtils.deepDispose(model.scene);
        return;
      }
      // Hidden until its first pose is on, so the T-pose never shows (vrmView.ts `reveal`).
      model.scene.visible = false;
      view.scene.add(model.scene);
      vrm = model;
      mixer = new THREE.AnimationMixer(model.scene);
      // A gesture ran to its end: the next one, or back to the talking clips.
      mixer.addEventListener("finished", (event) => gestures.finished(event.action));
      rest = restBounds(model);
      bounds = rest;
      frame(view.camera, bounds);
      // It walks in onto its place, then says hello (VrmAvatar.tsx walkIn); with neither clip it stands.
      gestures.learn(files.clips);
      const walks = gestures.gesture(MOMENT_CLIPS.arrive, SIDE);
      const greets = gestures.gesture(MOMENT_CLIPS.greet);
      if (!walks && !greets) stand(model);
      // The rest load in turn; the first that loads starts the talking clips when nothing else plays
      // (VrmAvatar.tsx loadClips).
      let started = gestures.busy();
      for (const key of files.clips) {
        const got = await clipAt(key, model);
        if (disposed) return;
        if (!got) continue;
        poolLoadedClip(pools, key, got.motion);
        if (!started) {
          started = true;
          applyPose();
        }
      }
    } catch (error) {
      if (!disposed) events.onError?.(error instanceof Error ? error.message : String(error));
    }
  };

  startFrames();
  void load();

  return {
    speaking(on) {
      if (on === speaking) return;
      speaking = on;
      applyPose();
    },
    show(on) {
      if (on === shown) return;
      shown = on;
      if (on) {
        clock.getDelta();
        startFrames();
        applyPose();
      } else {
        stopFrames();
        rotation.stop();
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopFrames();
      rotation.stop();
      gestures.clear();
      view.observer?.disconnect();
      if (mixer) {
        mixer.stopAllAction();
        if (vrm) mixer.uncacheRoot(vrm.scene);
      }
      mixer = null;
      current = null;
      if (vrm) {
        view.scene.remove(vrm.scene);
        VRMUtils.deepDispose(vrm.scene);
        vrm = null;
      }
      cache.clear();
      view.renderer.dispose();
      // Frees the GPU context now: a webview allows only a few live ones.
      view.renderer.forceContextLoss();
    },
  };
}
