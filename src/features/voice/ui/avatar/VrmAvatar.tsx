import { useEffect, useRef } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils, type VRM } from "@pixiv/three-vrm";
import {
  VRMAnimationLoaderPlugin,
  VRMLookAtQuaternionProxy,
  createVRMAnimationClip,
  type VRMAnimation,
} from "@pixiv/three-vrm-animation";
import { listDir, readBinaryFile } from "../../../../platform/tauri/fs";
import {
  armMotion,
  clipFor,
  clipRole,
  clipRotation,
  fullBodyView,
  keepsPlaying,
  mouthOpen,
  scanAvatarFolder,
  withBundledClips,
  type Bounds,
  type ClipRole,
  type ScoredClip,
} from "../../model/avatar";
import type { WorkState } from "../blob/WorkBlob";
import {
  FALLBACK_LOOPS,
  GESTURE_CLIPS,
  IDLE_STAGES,
  MOMENT_CLIPS,
  clipsByName,
  clipsForMoment,
  idleStage,
  momentForReply,
  nextGesture as nextGestureClip,
  type Said,
  type Side,
} from "../../model/gestures";

/*
 * The VRoid character in voice mode, drawn with three.js and pixiv's
 * three-vrm, as the owner's avatar (qor-avatar.jsx, a port of vidol) and web
 * terminal (QorVoiceChat.jsx) draw theirs: the .vrm loaded through GLTFLoader
 * with VRMLoaderPlugin, each .vrma through VRMAnimationLoaderPlugin and
 * `createVRMAnimationClip`, played on one AnimationMixer with a half-second
 * cross-fade, the "aa" expression opened with the voice's level, and a blink
 * every few seconds.
 *
 * The clips choose themselves: every .vrma in the owner's folders, and the
 * ones Watchman ships (model/bundledVoice.ts), is loaded and measured (model/avatar.ts `armMotion`), and `clipRotation` plays them
 * in turn, the livelier ones while it talks and the calmer ones while it
 * thinks. Only the advanced per-pose choice (`customClips`) overrides that.
 * Everything is read from this computer; nothing is uploaded.
 *
 * Loaded only when a VRoid character stands (VoiceAvatar.tsx imports this
 * file lazily), so three.js stays out of the app for everyone on the blob. Everything it made is freed on unmount, the WebGL context included.
 */

export interface VrmAvatarProps {
  /** The .vrm, by path on this computer. */
  character: string;
  /** Where the clips are: the owner's folders, and files added on their own. */
  folders: string[];
  files: string[];
  /** The clips Watchman ships (model/bundledVoice.ts), played beside the owner's. */
  bundledClips: string[];
  /** Advanced: a clip per pose, overriding the automatic choice; null when off. */
  customClips: Record<ClipRole, string> | null;
  state: WorkState;
  muted: boolean;
  /** A reply is being spoken. */
  speaking: boolean;
  /** The reply's voice level, 0..1, read every frame. */
  level: () => number;
  /** The reply last spoken (readAloud.ts), by a new id each time: its words call a gesture (model/gestures.ts). */
  said?: Said | null;
  /** A clip started on its own (not a reply's gesture, whose sound readAloud.ts plays): its sound, model/clipSounds.ts. */
  onClipStart?: (clip: string) => void;
  /** Where the figure stands, so it walks in from that side. */
  side?: Side;
  onError?: (message: string) => void;
}

/** The cross-fade between two clips, in seconds (vidol's). */
const FADE = 0.5;
/** How quickly the mouth follows the voice. */
const MOUTH_EASE = 0.45;
/** A narrow field of view: little perspective, so the feet and the head show at true size. */
const FOV = 22;
async function bytesOf(path: string): Promise<ArrayBuffer> {
  const bytes = await readBinaryFile(path);
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes.buffer as ArrayBuffer)
    : (bytes.slice().buffer as ArrayBuffer);
}

async function loadCharacter(path: string): Promise<VRM> {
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

type LoadedClip = { clip: THREE.AnimationClip; motion: number };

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

/** Every .vrma in the owner's folders and added files, once each, then the bundled ones (model/avatar.ts `withBundledClips`). */
async function findClips(folders: string[], files: string[], bundled: string[]): Promise<string[]> {
  const found = await Promise.all(folders.map((folder) => scanAvatarFolder(folder, listDir)));
  return withBundledClips([...found.flat(), ...files], bundled);
}

/** Arms down, for a character with no clip to stand in (the rest pose is a T). */
function restPose(vrm: VRM) {
  vrm.humanoid.resetNormalizedPose();
  const left = vrm.humanoid.getNormalizedBoneNode("leftUpperArm");
  const right = vrm.humanoid.getNormalizedBoneNode("rightUpperArm");
  if (left) left.rotation.z = -1.2;
  if (right) right.rotation.z = 1.2;
}

/**
 * The character's own bounds, standing at rest (arms down): the skinned
 * meshes as posed, so the hair, the shoes and a long skirt count.
 */
function restBounds(vrm: VRM): Bounds {
  restPose(vrm);
  vrm.update(0);
  vrm.scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(vrm.scene, true);
  return { min: box.min, max: box.max };
}

/** Aims the camera so the whole character shows, its feet on the canvas's bottom edge (model/avatar.ts `fullBodyView`). */
function frame(camera: THREE.PerspectiveCamera, bounds: Bounds) {
  const view = fullBodyView(bounds, camera.aspect, FOV);
  camera.position.set(view.position.x, view.position.y, view.position.z);
  camera.lookAt(view.target.x, view.target.y, view.target.z);
  camera.far = view.position.z - bounds.min.z + 10;
  camera.updateProjectionMatrix();
}

/** Before a character loads: a person of about 1.6 m, so the first frame is not empty space. */
const PLACEHOLDER: Bounds = { min: { x: -0.3, y: 0, z: -0.2 }, max: { x: 0.3, y: 1.6, z: 0.2 } };

type Stage = {
  /** The pose now, and the owner's own clip for it ("" to let the clips choose). */
  pose: (role: ClipRole, custom: string) => void;
  /** A reply is being said: the gesture its words call for. */
  say: (text: string, clip?: string | null) => void;
  dispose: () => void;
};

/** How often the idle stages are looked at, ms. */
const IDLE_CHECK_MS = 5000;

type Live = Pick<
  VrmAvatarProps,
  "speaking" | "level" | "onError" | "folders" | "files" | "bundledClips" | "side" | "onClipStart"
>;

function mountStage(
  canvas: HTMLCanvasElement,
  character: string,
  live: { current: Live },
  initial: { role: ClipRole; custom: string },
): Stage {
  let disposed = false;
  let vrm: VRM | null = null;
  let mixer: THREE.AnimationMixer | null = null;
  let current: THREE.AnimationAction | null = null;
  /** `current` was started as a loop; false when it played once (a gesture). */
  let currentLoops = false;
  let wanted = "";
  let pose = initial;
  const loaded = new Map<string, Promise<LoadedClip | null>>();
  /**
   * The owner's clips loaded so far, with how much each moves: what the
   * rotation chooses from. His named gesture clips (model/gestures.ts) stay
   * out of it, but for the thinking ones, which loop while it works, and the
   * calm ones, which loop when he has no other clips.
   */
  const general: ScoredClip[] = [];
  const working: ScoredClip[] = [];
  const fallback: ScoredClip[] = [];
  /** His gesture clips by name, for `nextGesture`. */
  const gestures = new Map<string, string>();

  // See-through: no clear colour, so the app or the desktop shows around the character.
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, premultipliedAlpha: true });
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  scene.background = null;
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 20);
  const light = new THREE.DirectionalLight(0xffffff, Math.PI);
  light.position.set(1, 1, 1).normalize();
  scene.add(light);
  scene.add(new THREE.AmbientLight(0xffffff, 0.6));
  let bounds = PLACEHOLDER;
  /** The next loop started makes its sound: set when the pose changes, so the rotation doesn't chatter. */
  let loopSoundDue = false;

  const fit = () => {
    const width = canvas.clientWidth || canvas.parentElement?.clientWidth || 1;
    const height = canvas.clientHeight || canvas.parentElement?.clientHeight || 1;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    frame(camera, bounds);
  };
  fit();
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
  observer?.observe(canvas);

  const clipAt = (path: string, model: VRM) => {
    if (!loaded.has(path)) loaded.set(path, loadClip(path, model).catch(() => null));
    return loaded.get(path)!;
  };

  /** Shows the character once its first pose is on, so the T-pose never flashes. */
  const reveal = (model: VRM) => {
    if (model.scene.visible) return;
    mixer?.update(0.001);
    model.update(0.001);
    model.scene.visible = true;
  };

  /**
   * Plays `path` on a loop, or whole and once (`once`, a gesture); true when
   * it started. A clip newly started makes its sound (`onClipStart`), unless
   * `sound` is off (a reply's gesture).
   */
  const play = async (path: string, once = false, sound = true): Promise<boolean> => {
    wanted = path;
    const model = vrm;
    if (!model || !mixer) return false;
    const stand = () => {
      current = null;
      mixer?.stopAllAction();
      restPose(model);
      reveal(model);
      return false;
    };
    if (!path) return stand();
    const got = await clipAt(path, model);
    if (disposed || wanted !== path || !mixer) return false;
    // A clip that would not load: keep what is playing, or stand.
    if (!got) return current ? false : stand();
    const next = mixer.clipAction(got.clip);
    // The same clip already looping goes on; one that last played once (a
    // gesture, "waiting" say, which is also a loop) holds its last frame, so
    // it is started again as a loop (avatar.ts `keepsPlaying`).
    if (keepsPlaying(next === current, once, currentLoops)) return true;
    if (once) {
      next.setLoop(THREE.LoopOnce, 1);
      next.clampWhenFinished = true;
    } else {
      next.setLoop(THREE.LoopRepeat, Infinity);
    }
    next.reset().play();
    if (current && current !== next) current.crossFadeTo(next, FADE, true);
    current = next;
    currentLoops = !once;
    reveal(model);
    // A gesture always makes its sound; a loop only the first after the pose
    // changed (into thinking, say), not at each turn of the rotation.
    if (sound && (once || loopSoundDue)) live.current.onClipStart?.(path);
    if (!once) loopSoundDue = false;
    return true;
  };

  const rotation = clipRotation({
    clips: () => (pose.role === "thinking" && working.length ? working : general.length ? general : fallback),
    play: (path) => void play(path),
  });

  // Gestures (model/gestures.ts): each played whole and once, in order, then
  // the automatic animations take over again.
  const queue: { path: string; silent: boolean }[] = [];
  let gesturing: THREE.AnimationAction | null = null;
  let busy = false;
  const nextGesture = () => {
    const next = queue.shift();
    if (!next) {
      busy = false;
      gesturing = null;
      applyPose();
      return;
    }
    busy = true;
    rotation.stop();
    void play(next.path, true, !next.silent).then((started) => {
      if (disposed) return;
      if (started) gesturing = current;
      else nextGesture();
    });
  };
  /** Plays a gesture for `names`; `silent` for a reply's, whose sound came before the reply. */
  const gesture = (names: readonly string[], side: Side = "center", silent = false) => {
    // Turns kept across mounts (gestures.ts `nextGesture`), so each of a moment's clips comes round.
    const path = nextGestureClip(names, gestures, side);
    if (!path) return false;
    queue.push({ path, silent });
    if (!busy) nextGesture();
    return true;
  };

  // Quiet for a while: the idle stages, each once until something happens.
  let lastActivity = performance.now();
  let idleReached: number | null = null;
  const activity = () => {
    lastActivity = performance.now();
    idleReached = null;
  };
  const idleTimer = window.setInterval(() => {
    if (!vrm || busy || pose.custom || (pose.role !== "listening" && pose.role !== "idle")) return;
    const stage = idleStage(performance.now() - lastActivity);
    if (stage === null || stage === idleReached) return;
    idleReached = stage;
    gesture(IDLE_STAGES[stage]!.clips);
  }, IDLE_CHECK_MS);

  const applyPose = () => {
    if (!vrm || busy) return;
    if (pose.custom) {
      rotation.stop();
      void play(pose.custom);
    } else {
      rotation.setRole(pose.role);
    }
  };

  // Blink: closed briefly, every two to seven seconds (vidol's VrmTile).
  let blinkIn = 2 + Math.random() * 4;
  let blinkPhase = -1;
  let mouth = 0;
  let lastHeard = 0;
  let speakingSince = 0;
  let wasSpeaking = false;
  const clock = new THREE.Clock();
  let raf = 0;
  const tick = () => {
    raf = requestAnimationFrame(tick);
    const delta = Math.min(clock.getDelta(), 0.1);
    const model = vrm;
    if (model) {
      const now = performance.now();
      const { speaking } = live.current;
      if (speaking && !wasSpeaking) speakingSince = now;
      wasSpeaking = speaking;
      const level = speaking ? live.current.level() : 0;
      if (level >= 0.04) lastHeard = now;
      const target = mouthOpen({
        speaking,
        level,
        unheardMs: now - Math.max(lastHeard, speakingSince),
        seconds: now / 1000,
      });
      mouth += (target - mouth) * MOUTH_EASE;
      model.expressionManager?.setValue("aa", mouth < 0.01 ? 0 : mouth);

      if (blinkPhase < 0) {
        blinkIn -= delta;
        if (blinkIn <= 0) blinkPhase = 0;
      } else {
        blinkPhase += delta * 8;
        const closed = blinkPhase < 1 ? blinkPhase : Math.max(0, 2 - blinkPhase);
        model.expressionManager?.setValue("blink", closed);
        if (blinkPhase >= 2) {
          blinkPhase = -1;
          blinkIn = 2 + Math.random() * 5;
        }
      }
      mixer?.update(delta);
      model.update(delta);
    }
    renderer.render(scene, camera);
  };
  raf = requestAnimationFrame(tick);

  void (async () => {
    try {
      const model = await loadCharacter(character);
      if (disposed) {
        VRMUtils.deepDispose(model.scene);
        return;
      }
      model.scene.visible = false;
      scene.add(model.scene);
      vrm = model;
      mixer = new THREE.AnimationMixer(model.scene);
      // A gesture ran to its end: the next one, or back to the automatic animations.
      mixer.addEventListener("finished", (event) => {
        if (event.action === gesturing) {
          gesturing = null;
          nextGesture();
        }
      });
      bounds = restBounds(model);
      frame(camera, bounds);

      const paths = await findClips(live.current.folders, live.current.files, live.current.bundledClips);
      if (disposed) return;
      for (const [name, path] of clipsByName(paths)) if (GESTURE_CLIPS.has(name)) gestures.set(name, path);
      // Voice mode opens: it walks in onto its place, then says hello.
      gesture(MOMENT_CLIPS.arrive, live.current.side ?? "center");
      gesture(MOMENT_CLIPS.greet);
      // Without those, the first clip that loads starts it moving; the rest join the rotation as they load.
      let started = busy;
      for (const path of paths) {
        const got = await clipAt(path, model);
        if (disposed) return;
        if (!got) continue;
        const name = clipsByName([path]).keys().next().value ?? "";
        const clip = { path, motion: got.motion };
        if (MOMENT_CLIPS.working.includes(name)) working.push(clip);
        if (FALLBACK_LOOPS.includes(name)) fallback.push(clip);
        if (!GESTURE_CLIPS.has(name)) general.push(clip);
        if (!started) {
          started = true;
          applyPose();
        }
      }
      if (!started) applyPose();
    } catch (error) {
      if (!disposed) live.current.onError?.(error instanceof Error ? error.message : String(error));
    }
  })();

  return {
    pose: (role, custom) => {
      if (role !== pose.role) {
        activity();
        loopSoundDue = true;
      }
      pose = { role, custom };
      applyPose();
    },
    // A reply's gesture: its sound was played before the reply (readAloud.ts
    // lead-in, model/clipSounds.ts), with the clip it chose when this
    // character has it; so the gesture itself is silent.
    say: (text, clip) => {
      activity();
      const chosen = clip ? gestures.get(clip) : undefined;
      if (chosen) {
        queue.push({ path: chosen, silent: true });
        if (!busy) nextGesture();
        return;
      }
      const moment = momentForReply(text);
      if (moment) gesture(clipsForMoment(moment, gestures), "center", true);
    },
    dispose: () => {
      disposed = true;
      window.clearInterval(idleTimer);
      queue.length = 0;
      rotation.stop();
      cancelAnimationFrame(raf);
      observer?.disconnect();
      if (mixer) {
        mixer.stopAllAction();
        if (vrm) mixer.uncacheRoot(vrm.scene);
      }
      mixer = null;
      current = null;
      if (vrm) {
        scene.remove(vrm.scene);
        VRMUtils.deepDispose(vrm.scene);
        vrm = null;
      }
      loaded.clear();
      general.length = 0;
      working.length = 0;
      fallback.length = 0;
      renderer.dispose();
      // Frees the GPU context now, not whenever the canvas is collected:
      // a webview only allows a handful of live contexts.
      renderer.forceContextLoss();
    },
  };
}

export default function VrmAvatar(props: VrmAvatarProps) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const stage = useRef<Stage | null>(null);
  const live = useRef<Live>(props);
  live.current = props;
  const role = clipRole(props.state, props.muted);
  const custom = props.customClips ? clipFor(role, props.customClips) : "";
  const poseRef = useRef({ role, custom });
  poseRef.current = { role, custom };

  useEffect(() => {
    if (!canvas.current) return;
    const mounted = mountStage(canvas.current, props.character, live, poseRef.current);
    stage.current = mounted;
    return () => {
      stage.current = null;
      mounted.dispose();
    };
  }, [props.character]);

  useEffect(() => {
    stage.current?.pose(role, custom);
  }, [role, custom]);

  useEffect(() => {
    if (props.said) stage.current?.say(props.said.text, props.said.clip);
  }, [props.said?.id]);

  return <canvas ref={canvas} aria-hidden data-vrm-avatar="" className="block h-full w-full" />;
}
