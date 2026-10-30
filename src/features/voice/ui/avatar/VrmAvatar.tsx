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
import { readBinaryFile } from "../../../../platform/tauri/fs";
import { clipFor, clipRole, mouthOpen, type ClipRole } from "../../model/avatar";
import type { WorkState } from "../blob/WorkBlob";

/*
 * The VRoid character in voice mode, drawn with three.js and pixiv's
 * three-vrm, as the owner's avatar (qor-avatar.jsx, a port of vidol) and web
 * terminal (QorVoiceChat.jsx) draw theirs: the .vrm
 * loaded through GLTFLoader with VRMLoaderPlugin, each .vrma through
 * VRMAnimationLoaderPlugin and `createVRMAnimationClip`, played on one
 * AnimationMixer with a half-second cross-fade between poses, the "aa"
 * expression opened with the voice's level, and a blink every few seconds.
 *
 * Loaded only when the owner picks a VRoid character (VoiceAvatar.tsx imports
 * this file lazily), so three.js stays out of the app for everyone on the
 * blob. Everything it made is freed on unmount, the WebGL context included.
 */

export type VrmFraming = "body" | "bust";

export interface VrmAvatarProps {
  /** The .vrm, by path on this computer. */
  character: string;
  clips: Record<ClipRole, string>;
  state: WorkState;
  muted: boolean;
  /** A reply is being spoken. */
  speaking: boolean;
  /** The reply's voice level, 0..1, read every frame. */
  level: () => number;
  /** Head to waist in the panel; head and shoulders in a pill or on the bar. */
  framing: VrmFraming;
  onError?: (message: string) => void;
}

/** The cross-fade between two poses, in seconds (vidol's). */
const FADE = 0.5;
/** How quickly the mouth follows the voice. */
const MOUTH_EASE = 0.45;
/** Field of view, and the height shown for each framing, in metres. */
const FOV = 30;
const SHOWN = { body: 0.95, bust: 0.42 } as const;
/** Where the view centres, below the head, for each framing. */
const DROP = { body: 0.3, bust: 0.06 } as const;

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

async function loadClip(path: string, vrm: VRM): Promise<THREE.AnimationClip | null> {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
  const gltf = await loader.parseAsync(await bytesOf(path), "");
  const animation = (gltf.userData.vrmAnimations as VRMAnimation[] | undefined)?.[0];
  return animation ? createVRMAnimationClip(animation, vrm) : null;
}

/** Arms down, for a character with no clip to stand in (the rest pose is a T). */
function restPose(vrm: VRM) {
  vrm.humanoid.resetNormalizedPose();
  const left = vrm.humanoid.getNormalizedBoneNode("leftUpperArm");
  const right = vrm.humanoid.getNormalizedBoneNode("rightUpperArm");
  if (left) left.rotation.z = -1.2;
  if (right) right.rotation.z = 1.2;
}

/** Points the camera at the character's head, the framing's height in view. */
function frame(camera: THREE.PerspectiveCamera, vrm: VRM | null, framing: VrmFraming) {
  const head = new THREE.Vector3(0, 1.4, 0);
  const node = vrm?.humanoid.getNormalizedBoneNode("head");
  if (node) {
    node.updateWorldMatrix(true, false);
    node.getWorldPosition(head);
  }
  const y = head.y - DROP[framing];
  const distance = SHOWN[framing] / 2 / Math.tan(THREE.MathUtils.degToRad(FOV / 2));
  camera.position.set(0, y, distance);
  camera.lookAt(0, y, 0);
}

type Stage = {
  /** Plays `path` (a .vrma), or the rest pose for "". */
  play: (path: string) => void;
  dispose: () => void;
};

type Live = Pick<VrmAvatarProps, "speaking" | "level" | "framing" | "onError">;

function mountStage(canvas: HTMLCanvasElement, character: string, live: { current: Live }, initial: string): Stage {
  let disposed = false;
  let vrm: VRM | null = null;
  let mixer: THREE.AnimationMixer | null = null;
  let current: THREE.AnimationAction | null = null;
  let wanted = initial;
  const clips = new Map<string, Promise<THREE.AnimationClip | null>>();

  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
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
    camera.updateProjectionMatrix();
  };
  fit();
  frame(camera, null, live.current.framing);
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
  observer?.observe(canvas);

  const play = async (path: string) => {
    wanted = path;
    const model = vrm;
    if (!model || !mixer) return;
    if (!path) {
      current = null;
      mixer.stopAllAction();
      restPose(model);
      return;
    }
    if (!clips.has(path)) clips.set(path, loadClip(path, model).catch(() => null));
    const clip = await clips.get(path)!;
    // Superseded, unmounted or broken: leave the pose that is playing.
    if (disposed || wanted !== path || !clip || !mixer) return;
    const next = mixer.clipAction(clip);
    if (next === current) return;
    next.setLoop(THREE.LoopRepeat, Infinity);
    next.reset().play();
    if (current) current.crossFadeTo(next, FADE, true);
    current = next;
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
      // Hidden until its first pose is on, so the T-pose never flashes.
      model.scene.visible = false;
      scene.add(model.scene);
      vrm = model;
      mixer = new THREE.AnimationMixer(model.scene);
      frame(camera, model, live.current.framing);
      if (wanted) await play(wanted);
      if (disposed) return;
      // No clip chosen, or it would not load: arms down rather than a T.
      if (!current) restPose(model);
      mixer.update(0.001);
      model.update(0.001);
      model.scene.visible = true;
    } catch (error) {
      if (!disposed) live.current.onError?.(error instanceof Error ? error.message : String(error));
    }
  })();

  return {
    play: (path) => void play(path),
    dispose: () => {
      disposed = true;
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
      clips.clear();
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
  const clip = clipFor(clipRole(props.state, props.muted), props.clips);
  const clipRef = useRef(clip);
  clipRef.current = clip;

  useEffect(() => {
    if (!canvas.current) return;
    const mounted = mountStage(canvas.current, props.character, live, clipRef.current);
    stage.current = mounted;
    return () => {
      stage.current = null;
      mounted.dispose();
    };
  }, [props.character]);

  useEffect(() => {
    stage.current?.play(clip);
  }, [clip]);

  return <canvas ref={canvas} aria-hidden data-vrm-avatar="" className="block h-full w-full" />;
}
