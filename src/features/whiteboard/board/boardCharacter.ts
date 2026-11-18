import * as THREE from "three";
import { VRMUtils, type VRM } from "@pixiv/three-vrm";
import { clipRotation, type ClipRole } from "../../voice/model/avatar";
import { parseCharacter, parseClip, type LoadedClip } from "../../voice/ui/avatar/vrmParse";
import { createStageView, frame, PLACEHOLDER, restBounds, restPose, reveal } from "../../voice/ui/avatar/vrmView";
import { newFace, stepBlink, stepMouth } from "../../voice/ui/avatar/vrmFace";
import { newClipPools, poolLoadedClip, rotationPool } from "../../voice/ui/avatar/vrmClips";

/*
 * THE VOICE CHARACTER ON THE WHITEBOARD, IN 3-D (the owner, 2026-11-17: the board shows the SAME 3-D character as
 * Watchman while hands-free speaks in Whiteboard mode, not only its picture). The board is a page in a child webview
 * that Watchman's own drawing cannot cover, so the page draws the character itself, with Watchman's own code: the
 * character and clips parsed as voice mode parses them (voice/ui/avatar/vrmParse.ts), the same renderer and camera
 * (vrmView.ts), the same blink and mouth (vrmFace.ts), and the same talking clips (vrmClips.ts `rotationPool`,
 * model/avatar.ts `clipRotation`). Voice mode's walk-in, gestures and desk and floor scenes stay in voice mode: the
 * board has none of their props, and the character is there only while the voice speaks.
 *
 * Bundled with three.js and three-vrm into the board page's vendor/character.js by scripts/stage-whiteboard.mjs
 * (stage-whiteboard-lib.mjs ENTRIES.character); the page (debug-board-server/page/app.js `startFigure`) imports it
 * lazily as "watchman-character" and passes the files the board server serves (`/api/voice/character`,
 * `/api/voice/clip/N`, lib/board-api.js), which are the very files Watchman's voice mode draws (Watchman posts their
 * paths: whiteboard/model/boardVoice.ts). The board has no voice level, so the mouth follows `spokenLevel`.
 */

/** The cross-fade between two clips, in seconds, as voice mode's (VrmAvatar.tsx FADE). */
const FADE = 0.5;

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
 * The character on `canvas`: loaded from `files`, standing at rest until a clip plays, its mouth moving while the
 * voice speaks. Called by the board page (app.js `startFigure`); calls `createStageView`, `parseCharacter`,
 * `parseClip`, `clipRotation`, `stepMouth`, `stepBlink`.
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
  const loaded = new Map<string, LoadedClip>();
  let current: THREE.AnimationAction | null = null;

  // One clip at a time, looping, cross-faded; "" stands it at rest (VrmAvatar.tsx createClipPlayer's loop half).
  const play = (key: string) => {
    if (!vrm || !mixer) return;
    const got = key ? loaded.get(key) : undefined;
    if (!got) {
      mixer.stopAllAction();
      current = null;
      restPose(vrm);
      reveal(vrm, mixer);
      return;
    }
    const next = mixer.clipAction(got.clip);
    if (next === current) return;
    next.setLoop(THREE.LoopRepeat, Infinity);
    next.reset().play();
    if (current) current.crossFadeTo(next, FADE, true);
    current = next;
    reveal(vrm, mixer);
  };
  const role = (): ClipRole => (speaking ? "talking" : "idle");
  const rotation = clipRotation({ clips: () => rotationPool(role(), pools), play });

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
      model.scene.visible = false;
      view.scene.add(model.scene);
      vrm = model;
      mixer = new THREE.AnimationMixer(model.scene);
      bounds = restBounds(model);
      frame(view.camera, bounds);
      // Stands at rest until a clip loads; the first clip starts the rotation.
      play("");
      for (const key of files.clips) {
        let got: LoadedClip | null = null;
        try {
          got = await parseClip(await files.clip(key), model);
        } catch (error) {
          console.warn(`[board] the clip ${key} did not load`, error);
        }
        if (disposed) return;
        if (!got) continue;
        loaded.set(key, got);
        poolLoadedClip(pools, key, got.motion);
        if (shown) rotation.refresh();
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
      if (vrm && shown) rotation.setRole(role());
    },
    show(on) {
      if (on === shown) return;
      shown = on;
      if (on) {
        clock.getDelta();
        startFrames();
        if (vrm) rotation.setRole(role());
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
      loaded.clear();
      view.renderer.dispose();
      // Frees the GPU context now: a webview allows only a few live ones.
      view.renderer.forceContextLoss();
    },
  };
}
