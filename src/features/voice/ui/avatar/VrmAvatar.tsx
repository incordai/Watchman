// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { VRMUtils, type VRM } from "@pixiv/three-vrm";
import {
  clipRole,
  clipRotation,
  keepsPlaying,
  TALK_PAUSE_HOLD_MS,
  THINKING_PHASE_HOLD_MS,
  type Bounds,
  type ClipRole,
} from "../../model/avatar";
import type { WorkState } from "../blob/WorkBlob";
import { agentPhaseHeld, subscribeAgentPhase } from "../../model/agentActivity";
import { MOMENT_CLIPS, WALK_BACK_CLIP, WALK_OFF_CLIP, clipsByName, type Said, type Side } from "../../model/gestures";
import { createClipCache, findClips, loadCharacter, type ClipCache } from "./vrmLoad";
import { createStageView, frame, PLACEHOLDER, restBounds, restPose, reveal, type StageView } from "./vrmView";
import { newFace, setExpression, stepBlink, stepExpressions, stepMouth, EMOTION_EXPRESSIONS, expressionForClip, expressionForReply, type FaceState } from "./vrmFace";
import { applyLookAtFrame, newLookAt, type LookAtState } from "./vrmLookAt";
import { canvasPointerNdc, createHeadHitbox, hitTestCharacter, type TouchTarget } from "./vrmTouch";
import { pickTouchReaction, type TouchArea, type TouchReaction } from "../../model/touchReactions";
import {
  clearClipPools,
  clipSoundDue,
  clipTravel,
  dancePool,
  idleAllowed,
  idlePosePool,
  newClipPools,
  poolLoadedClip,
  rotationPool,
  walkOffset,
  type ClipPools,
  type ClipTravel,
} from "./vrmClips";
import { createGestureQueue, startIdleWatch, startTalkGestures, type GestureQueue } from "./vrmGestures";
import { createDanceController } from "./vrmDance";
import { createPropStage, laptopBridge, measureCharacter, propsForClip, type CharacterSize, type PropStage } from "./vrmProps";
import { logClipStart, logLoadFailed } from "./clipLog";
import { characterPresent, markCharacterArrived, markCharacterLeft } from "../../model/characterPresence";
import { activeVoiceSurface } from "../../model/voiceSurface";
import { bundledVoice } from "../../model/bundledVoice";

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
 * thinks, and the named gestures (model/gestures.ts) play over them.
 * Everything is read from this computer; nothing is uploaded.
 *
 * Loaded only when a VRoid character stands (VoiceAvatar.tsx imports this
 * file lazily), so three.js stays out of the app for everyone on the blob. Everything it made is freed on unmount, the WebGL context included.
 *
 * The stage's parts live beside this file: loading (vrmLoad.ts), the
 * renderer and camera (vrmView.ts), the face's blink and mouth (vrmFace.ts),
 * the clip pools (vrmClips.ts), the gesture queue and idle watch
 * (vrmGestures.ts), and the props the owner's pack clips hold in a hand or on the lap (vrmProps.ts).
 */

export interface VrmAvatarProps {
  /** The .vrm, by path on this computer. */
  character: string;
  /** Where the clips are: the owner's folders, and files added on their own. */
  folders: string[];
  files: string[];
  /** The clips Watchman ships (model/bundledVoice.ts), played beside the owner's. */
  bundledClips: string[];
  state: WorkState;
  muted: boolean;
  /** A reply is being spoken. */
  speaking: boolean;
  /** Dance entertainment mode: cycle dance clips synced with bundled music tracks. */
  dancing?: boolean;
  /** The reply's voice level, 0..1, read every frame. */
  level: () => number;
  /** The reply last spoken (readAloud.ts), by a new id each time: its words call a gesture (model/gestures.ts). */
  said?: Said | null;
  /** A clip started on its own (not a reply's gesture, whose sound readAloud.ts plays): its sound, model/clipSounds.ts. */
  onClipStart?: (clip: string) => void;
  /** The character was tapped in a body zone while idle/listening/thinking. */
  onTouchReact?: (area: TouchArea, reaction: TouchReaction) => void;
  /** Where the figure stands, so it walks in from that side. */
  side?: Side;
  /** The character is showing, its first pose on: VoiceAvatar.tsx takes its loading circle away. */
  onReady?: () => void;
  onError?: (message: string) => void;
}

/** The cross-fade between two clips, in seconds (vidol's). */
const FADE = 0.5;

/** A clip's name from its path ("" for none): the file's name, lower case, without .vrma. */
const clipName = (path: string | null): string => (path ? (clipsByName([path]).keys().next().value ?? "") : "");

type Stage = {
  /** The pose now: its clips choose themselves. */
  pose: (role: ClipRole) => void;
  /** A reply is being said: the gesture its words call for. */
  say: (text: string, clip?: string | null) => void;
  /** Starts or stops dance mode with music. */
  dance: (active: boolean) => void;
  dispose: () => void;
};

type Live = Pick<
  VrmAvatarProps,
  "speaking" | "level" | "onError" | "onReady" | "folders" | "files" | "bundledClips" | "side" | "onClipStart" | "onTouchReact"
>;

/** What the stage's parts share, changed as the character loads and goes. */
type StageState = {
  disposed: boolean;
  vrm: VRM | null;
  mixer: THREE.AnimationMixer | null;
  pose: { role: ClipRole; dancing?: boolean };
  bounds: Bounds;
  /** What she measures standing at rest, read once when she is placed: the props are sized to it (vrmProps.ts). */
  size: CharacterSize | null;
  /** It is walking off: the frame loop moves its root with the clip's weight. */
  walk: { action: THREE.AnimationAction; travel: ClipTravel } | null;
  /** The pack's props (vrmProps.ts), once loaded, and the clip on screen whose props show. */
  props: PropStage | null;
  /** Head hitbox for touch raycasting (`vrmTouch.ts`). */
  touch: TouchTarget | null;
  lastTouchReaction: TouchReaction | null;
  face: FaceState;
  lookAt: LookAtState;
  shown: string | null;
  /**
   * Her clips are still loading: with nothing yet to play for her pose she stays hidden behind the
   * loading circle, never shown in her bare rest pose (the owner, 2026-11-19: on a page change she
   * stood with her arms up until a clip came; it must be the full circle until then).
   */
  loading: boolean;
};

/**
 * Starts `action` from its start: whole and once, holding its last frame (a
 * gesture), or on a loop.
 * Called by `createClipPlayer`'s play; calls nothing.
 */
function startAction(action: THREE.AnimationAction, once: boolean) {
  if (once) {
    action.setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
  } else {
    action.setLoop(THREE.LoopRepeat, Infinity);
  }
  action.reset().play();
}

/**
 * The clip player: one action at a time on the stage's mixer, cross-faded.
 * Called by `mountStage`; its play by the rotation and the gesture queue;
 * calls `clips.at`, `keepsPlaying`, `startAction`, `restPose`, `reveal`, `onClipStart`.
 * Exported for voiceWalk.test.ts.
 */
export function createClipPlayer(
  state: Pick<StageState, "disposed" | "vrm" | "mixer" | "pose" | "walk"> & Partial<Pick<StageState, "loading">>,
  clips: Pick<ClipCache, "at">,
  onClipStart: (path: string) => void,
  /** The clip now on screen, null when it stands with none: its props show (vrmProps.ts). */
  onShow: (path: string | null) => void = () => undefined,
) {
  let current: THREE.AnimationAction | null = null;
  /** `current` was started as a loop; false when it played once (a gesture). */
  let currentLoops = false;
  let wanted = "";
  /** The next loop started makes its sound: set when the pose changes, so the rotation doesn't chatter. */
  let loopSoundDue = false;

  const stand = (model: VRM) => {
    current = null;
    // Nothing plays now, so nothing else would put it back on its place.
    state.walk = null;
    model.scene.position.set(0, 0, 0);
    state.mixer?.stopAllAction();
    restPose(model);
    // While her clips load, a pose with none yet waits hidden: the loading circle stays (`StageState.loading`).
    if (!state.loading) reveal(model, state.mixer);
    onShow(null);
    return false;
  };

  /**
   * Plays `path` on a loop, or whole and once (`once`, a gesture); true when
   * it started. A clip newly started makes its sound (`onClipStart`), unless
   * `sound` is off (a reply's gesture). `walkOff`: it is the character leaving,
   * asked of this clip alone, so it can't fall to whatever plays next.
   */
  const play = async (path: string, once = false, sound = true, walkOff = false): Promise<boolean> => {
    wanted = path;
    const model = state.vrm;
    if (!model || !state.mixer) return false;
    if (!path) return stand(model);
    const got = await clips.at(path, model);
    const mixer = state.mixer;
    if (state.disposed || wanted !== path || !mixer) return false;
    // A clip that would not load: keep what is playing, or stand.
    if (!got) return current ? false : stand(model);
    const next = mixer.clipAction(got.clip);
    // The same clip already looping goes on; one that last played once (a
    // gesture, "waiting" say, which is also a loop) holds its last frame, so
    // it is started again as a loop (avatar.ts `keepsPlaying`).
    if (keepsPlaying(next === current, once, currentLoops)) return true;
    startAction(next, once);
    // Walking off starts where it stands and where the clip sets off, past its
    // standing still; any other clip puts it back on its place.
    const travel = walkOff ? clipTravel(got.clip) : null;
    state.walk = travel ? { action: next, travel } : null;
    if (travel) next.time = travel.startsAt;
    else model.scene.position.set(0, 0, 0);
    if (current && current !== next) current.crossFadeTo(next, FADE, true);
    current = next;
    currentLoops = !once;
    onShow(path);
    reveal(model, mixer);
    // A gesture always asks to make its sound; a loop the first after the pose
    // changed, and at each turn while it works (thinking): clipSounds.ts decides
    // whether the agent's work calls for one, at most one a while.
    if (clipSoundDue(sound, once, loopSoundDue || state.pose.role === "thinking")) onClipStart(path);
    if (!once) loopSoundDue = false;
    return true;
  };

  return {
    play,
    /** The action playing now. */
    current: () => current,
    /** Forgets the action (the stage is going). */
    forget: () => {
      current = null;
    },
    /**
     * Woken mid-walk: where it had walked to and the clip it was on are dropped,
     * with no cross-fade from them, for the walk in that follows (`Stage.say`).
     */
    restart: () => {
      wanted = "";
      if (state.vrm) stand(state.vrm);
    },
    /** The pose changed: the next loop started makes its sound. */
    soundDue: () => {
      loopSoundDue = true;
    },
  };
}

type ClipPlayer = ReturnType<typeof createClipPlayer>;

/** Everything one mounted stage is made of. */
type StageParts = {
  state: StageState;
  view: StageView;
  live: { current: Live };
  clips: ClipCache;
  pools: ClipPools;
  player: ClipPlayer;
  rotation: ReturnType<typeof clipRotation>;
  gestures: GestureQueue;
  idle: ReturnType<typeof startIdleWatch>;
  talk: ReturnType<typeof startTalkGestures>;
  dance: ReturnType<typeof createDanceController>;
  applyPose: () => void;
  stopFrames: () => void;
};

/**
 * One frame of the character: facial expressions, mouth with the voice, blink,
 * clips, smooth gaze/head LookAt, and the model moved on by `delta` seconds.
 * Called by `startFrameLoop`; calls `stepExpressions`, `stepMouth`, `stepBlink`, `applyLookAtFrame`.
 */
function animateModel(
  model: VRM,
  mixer: THREE.AnimationMixer | null,
  face: FaceState,
  lookAt: LookAtState,
  live: Live,
  delta: number,
  lookAtEnabled: boolean,
) {
  const now = performance.now();
  const weights = stepExpressions(face, now);
  for (const preset of EMOTION_EXPRESSIONS) model.expressionManager?.setValue(preset, weights[preset]);
  const mouth = stepMouth(face, live.speaking, () => live.level(), now);
  model.expressionManager?.setValue("aa", mouth);
  const closed = stepBlink(face, delta);
  if (closed !== null) model.expressionManager?.setValue("blink", closed);
  mixer?.update(delta);
  applyLookAtFrame(lookAt, model, delta, lookAtEnabled);
  model.update(delta);
}

/**
 * Draws every animation frame until the returned stop is called. `afterMove`, when given, runs
 * each frame once the clips have moved her and before the frame is drawn (the props' lid and
 * hand, vrmProps.ts `update`).
 * Called by `mountStage`; calls `newFace`, `animateModel`, `afterMove`, the renderer, and
 * `onReady` once, on the first frame the character is visible (voiceAvatar.test.ts).
 */
export function startFrameLoop(
  view: Pick<StageView, "renderer" | "scene" | "camera">,
  state: Pick<StageState, "vrm" | "mixer" | "walk"> & Partial<Pick<StageState, "face" | "lookAt" | "pose">>,
  live: { current: Live },
  afterMove: () => void = () => undefined,
) {
  const face = state.face ?? newFace();
  const lookAt = state.lookAt ?? newLookAt();
  const clock = new THREE.Clock();
  let raf = 0;
  let announced = false;
  let lastRenderAt = 0;
  // Adaptive frame pacing: 30 FPS while speaking/dancing/walking, 15 FPS while calm/idle,
  // and 0 FPS while the document is hidden — slashes WebKit GPU & WindowServer CPU on 8 GB Macs.
  const ACTIVE_FRAME_MS = 33;
  const IDLE_FRAME_MS = 66;
  const tick = (frameTime?: number) => {
    raf = requestAnimationFrame(tick);
    if (typeof document !== "undefined" && document.hidden) {
      clock.getDelta();
      return;
    }
    if (typeof frameTime === "number" && frameTime > 0) {
      const isActive = Boolean(live.current.speaking || state.pose?.dancing || state.walk);
      const minInterval = isActive ? ACTIVE_FRAME_MS : IDLE_FRAME_MS;
      if (announced && lastRenderAt > 0 && frameTime - lastRenderAt < minInterval) {
        return;
      }
      lastRenderAt = frameTime;
    }
    const delta = Math.min(clock.getDelta(), 0.1);
    const model = state.vrm;
    const lookAtEnabled = !state.pose?.dancing && !state.walk;
    if (model) animateModel(model, state.mixer, face, lookAt, live.current, delta, lookAtEnabled);
    if (model) afterMove();
    if (model && state.walk) {
      const at = walkOffset(state.walk.travel, model.scene.rotation.y, state.walk.action.getEffectiveWeight());
      model.scene.position.set(at.x, model.scene.position.y, at.z);
    }
    view.renderer.render(view.scene, view.camera);
    // Said after the frame that draws it, so nothing empty shows between the circle and the character.
    if (model?.scene.visible && !announced) {
      announced = true;
      live.current.onReady?.();
    }
  };
  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}

/**
 * Puts the loaded character on the stage, hidden until its first pose, with
 * its mixer (a finished gesture moves the queue on) and the camera framed on it.
 * Called by `loadStage`; calls `restBounds`, `frame`, `createHeadHitbox`.
 */
function placeModel({ state, view, gestures }: StageParts, model: VRM) {
  model.scene.visible = false;
  view.scene.add(model.scene);
  state.vrm = model;
  state.touch = createHeadHitbox(model);
  const mixer = new THREE.AnimationMixer(model.scene);
  state.mixer = mixer;
  // A gesture ran to its end: the next one, or back to the automatic animations.
  mixer.addEventListener("finished", (event) => gestures.finished(event.action));
  state.bounds = restBounds(model);
  // Measured now, still in the rest pose, before any clip moves her.
  state.size = measureCharacter(model, state.bounds);
  frame(view.camera, state.bounds);
}

/**
 * Loads each clip in turn into the rotation's pools. Without a gesture
 * playing, the first clip that loads starts it moving; the rest join the
 * rotation as they load.
 * Called by `loadStage`; calls `clips.at`, `poolLoadedClip`, `applyPose`.
 */
async function loadClips({ state, clips, pools, gestures, rotation, dance, applyPose }: StageParts, model: VRM, paths: string[]) {
  let started = gestures.busy();
  for (const path of paths) {
    const got = await clips.at(path, model);
    if (state.disposed) return;
    if (!got) continue;
    poolLoadedClip(pools, path, got.motion);
    // Her pose starts with its first clip, not with the first clip of any kind: a gesture loaded
    // first gave the pose nothing to play, and she stood in her rest pose until the pose changed.
    if (!started && !state.pose.dancing && rotationPool(state.pose.role, pools, agentPhaseHeld()).length > 0) {
      started = true;
      applyPose();
    }
  }
  state.loading = false;
  if (state.pose.dancing && !dance.active()) {
    // A dance asked for while she loaded: the poses picked meanwhile stop, as when a dance starts on a loaded stage.
    rotation.stop();
    dance.start();
    return;
  }
  if (!started) applyPose();
  // Every clip is in: a pose that began on the first of its clips picks again from them all, and
  // one left standing while they loaded is shown now. A gesture playing moves on by itself.
  else if (!gestures.busy() && !dance.active()) rotation.refresh();
}

/**
 * It walks in onto its place, then says hello.
 * Called by `loadStage`, and `Stage.say` when it is woken mid-walk.
 */
function walkIn(gestures: GestureQueue, side: Side | undefined) {
  gestures.gesture(MOMENT_CLIPS.arrive, side ?? "center");
  gestures.gesture(MOMENT_CLIPS.greet);
  markCharacterArrived();
}

/**
 * Loads the character, finds its clips, walks it in and says hello, then
 * loads the clips. A failure is reported (`onError`) unless the stage is gone.
 * Called by `mountStage`; calls `loadCharacter`, `placeModel`, `findClips`,
 * the gesture queue, `loadClips`.
 */
async function loadStage(parts: StageParts, character: string) {
  const { state, live, gestures } = parts;
  try {
    const model = await loadCharacter(character);
    if (state.disposed) {
      VRMUtils.deepDispose(model.scene);
      return;
    }
    placeModel(parts, model);
    // The props load beside the clips, never holding them up; a prop that won't load is left out.
    void loadProps(parts, model);
    const paths = await findClips(live.current.folders, live.current.files, live.current.bundledClips);
    if (state.disposed) return;
    gestures.learn(paths);
    // Voice mode opens, or the character comes back from sleep: it walks in. A stage rebuilt
    // because the page changed finds it already on its place and stands it there, no walk and
    // no second wave (model/characterPresence.ts); the first clip loaded starts its pose.
    if (!characterPresent()) walkIn(gestures, live.current.side);
    await loadClips(parts, model, paths);
  } catch (error) {
    if (!state.disposed) live.current.onError?.(error instanceof Error ? error.message : String(error));
  }
}

/**
 * The pack's props (vrmProps.ts) on the stage, showing those of the clip already on screen.
 * Called by `loadStage`; calls `bundledVoice`, `createPropStage`.
 */
async function loadProps({ state }: StageParts, model: VRM) {
  try {
    const voice = await bundledVoice();
    if (!voice?.props.length || state.disposed || !state.size) return;
    const props = await createPropStage(model, voice.props, state.size);
    if (state.disposed || state.vrm !== model) {
      props.dispose();
      return;
    }
    state.props = props;
    props.show(state.shown);
  } catch (error) {
    console.warn("[voice] the props did not load", error);
    logLoadFailed("props", "", error);
  }
}

/**
 * Stops everything and frees what the stage made, the WebGL context included.
 * Called by the stage's dispose (`mountStage`); calls the parts' stops,
 * `VRMUtils.deepDispose`, `clearClipPools`.
 */
function disposeStage(parts: StageParts) {
  const { state, view } = parts;
  state.disposed = true;
  parts.idle.stop();
  parts.talk.stop();
  parts.dance.stop();
  parts.gestures.clear();
  parts.rotation.stop();
  parts.stopFrames();
  view.observer?.disconnect();
  if (state.mixer) {
    state.mixer.stopAllAction();
    if (state.vrm) state.mixer.uncacheRoot(state.vrm.scene);
  }
  state.mixer = null;
  parts.player.forget();
  state.touch?.dispose();
  state.touch = null;
  state.props?.dispose();
  state.props = null;
  if (state.vrm) {
    view.scene.remove(state.vrm.scene);
    VRMUtils.deepDispose(state.vrm.scene);
    state.vrm = null;
  }
  parts.clips.clear();
  clearClipPools(parts.pools);
  view.renderer.dispose();
  // Frees the GPU context now, not whenever the canvas is collected:
  // a webview only allows a handful of live contexts.
  view.renderer.forceContextLoss();
}

/**
 * The stage on `canvas`: the view, the clip player and its rotation, the
 * gesture queue, the idle watch and the frame loop, then the character loads.
 * Called by `VrmAvatar`'s mount effect; calls `createStageView`,
 * `createClipPlayer`, `clipRotation`, `createGestureQueue`, `startIdleWatch`,
 * `startFrameLoop`, `loadStage`, `disposeStage`.
 */
function noteClipShown(state: StageState, path: string | null) {
  state.shown = path;
  state.props?.show(path);
  if (path && !state.pose.dancing && state.face.expression === "neutral") {
    const expr = expressionForClip(path);
    if (expr !== "neutral") setExpression(state.face, expr);
  }
  logClipStart({
    path,
    role: state.pose.role,
    phase: agentPhaseHeld(),
    needs: propsForClip(path).map((use) => use.prop),
    available: state.props?.available ?? null,
  });
}

function attachStagePointer(
  canvas: HTMLCanvasElement,
  state: StageState,
  view: StageParts["view"],
  live: { current: Live },
  idle: StageParts["idle"],
  gestures: StageParts["gestures"],
): () => void {
  const onPointerMove = (event: PointerEvent) => {
    const ndc = canvasPointerNdc(canvas, event.clientX, event.clientY);
    if (!ndc) return;
    state.lookAt.pointerX = ndc.x;
    state.lookAt.pointerY = ndc.y;
    state.lookAt.pointerActive = true;
  };
  const onPointerLeave = () => {
    state.lookAt.pointerActive = false;
  };
  const triggerTouch = (clientX: number, clientY: number) => {
    if (live.current.speaking || state.pose.dancing || state.walk || !state.vrm) return;
    const area = hitTestCharacter(canvas, clientX, clientY, view.camera, state.vrm, state.touch);
    if (!area) return;
    const reaction = pickTouchReaction(area, state.lastTouchReaction);
    state.lastTouchReaction = reaction;
    setExpression(state.face, reaction.expression);
    idle.activity();
    gestures.gesture(reaction.clips, "center", true);
    live.current.onTouchReact?.(area, reaction);
  };
  let pointerDownAt: { x: number; y: number } | null = null;
  let lastPointerTouchAt = 0;
  const onPointerDown = (event: PointerEvent) => {
    if (event.button > 0) return;
    pointerDownAt = { x: event.clientX, y: event.clientY };
  };
  const onPointerUp = (event: PointerEvent) => {
    if (!pointerDownAt) return;
    const moved = Math.hypot(event.clientX - pointerDownAt.x, event.clientY - pointerDownAt.y);
    pointerDownAt = null;
    if (moved > 14) return;
    lastPointerTouchAt = performance.now();
    triggerTouch(event.clientX, event.clientY);
  };
  const onCanvasClick = (event: MouseEvent) => {
    if (performance.now() - lastPointerTouchAt < 300) return;
    triggerTouch(event.clientX, event.clientY);
  };
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("click", onCanvasClick);
  return () => {
    canvas.removeEventListener("pointermove", onPointerMove);
    canvas.removeEventListener("pointerleave", onPointerLeave);
    canvas.removeEventListener("pointerdown", onPointerDown);
    canvas.removeEventListener("pointerup", onPointerUp);
    canvas.removeEventListener("click", onCanvasClick);
  };
}

function buildStageHandle(parts: StageParts, detachPointer: () => void, stopWatchingPhase: () => void): Stage {
  const { state, live, player, rotation, gestures, idle, dance, applyPose } = parts;
  return {
    pose: (role) => {
      if (role !== state.pose.role) {
        idle.activity();
        player.soundDue();
      }
      state.pose = { ...state.pose, role };
      applyPose();
    },
    say: (text, clip) => {
      idle.activity();
      if (clip === WALK_OFF_CLIP) {
        dance.stop();
        setExpression(state.face, "neutral");
        markCharacterLeft();
        gestures.walkOff(clip);
        return;
      }
      if (clip === WALK_BACK_CLIP) {
        if (!gestures.comeBack()) return;
        setExpression(state.face, "happy");
        player.restart();
        walkIn(gestures, live.current.side);
        if (!gestures.busy()) applyPose();
        return;
      }
      if (dance.active()) return;
      const expr = expressionForReply(text, clip);
      if (expr !== "neutral") setExpression(state.face, expr);
      gestures.say(text, clip);
    },
    dance: (active) => {
      state.pose = { ...state.pose, dancing: active };
      if (active) {
        idle.activity();
        gestures.clear();
        rotation.stop();
        setExpression(state.face, "happy", 0);
        if (state.vrm) dance.start();
      } else {
        dance.stop();
        setExpression(state.face, "neutral");
        rotation.stop();
        applyPose();
      }
    },
    dispose: () => {
      detachPointer();
      stopWatchingPhase();
      disposeStage(parts);
    },
  };
}

function mountStage(
  canvas: HTMLCanvasElement,
  character: string,
  live: { current: Live },
  initial: { role: ClipRole; dancing?: boolean },
): Stage {
  const state: StageState = {
    disposed: false,
    vrm: null,
    mixer: null,
    pose: initial,
    bounds: PLACEHOLDER,
    size: null,
    walk: null,
    props: null,
    touch: null,
    lastTouchReaction: null,
    face: newFace(),
    lookAt: newLookAt(),
    shown: null,
    loading: true,
  };
  const pools = newClipPools();
  const clips = createClipCache();
  const view = createStageView(canvas, () => state.bounds);
  const player = createClipPlayer(
    state,
    clips,
    (path) => live.current.onClipStart?.(path),
    (path) => noteClipShown(state, path),
  );
  let pendingBridgeTarget: string | null = null;
  const dance = createDanceController({
    danceClips: () => [...new Set([...dancePool(pools).map((c) => c.path), ...live.current.bundledClips, ...live.current.files])],
    playClip: (path) => {
      pendingBridgeTarget = null;
      void player.play(path, false, false);
    },
  });
  const rotation = clipRotation({
    clips: () => rotationPool(state.pose.role, pools, agentPhaseHeld()),
    idleClips: () => idlePosePool(pools),
    key: (role) => (role === "thinking" ? (agentPhaseHeld() ?? "") : ""),
    minHoldMs: THINKING_PHASE_HOLD_MS,
    play: (path) => {
      const bridge = laptopBridge(clipName(state.shown), clipName(path));
      if (bridge) {
        pendingBridgeTarget = path;
        if (gestures.gesture([bridge], "center", true)) return;
      }
      pendingBridgeTarget = null;
      void player.play(path);
    },
  });
  const playPendingOrNext = (resume: boolean) => {
    if (!state.vrm || gestures.busy() || dance.active()) return;
    if (pendingBridgeTarget) {
      const target = pendingBridgeTarget;
      pendingBridgeTarget = null;
      void player.play(target);
      return;
    }
    if (resume) rotation.resumeAfterGesture();
    else rotation.setRole(state.pose.role);
  };
  const applyPose = () => playPendingOrNext(false);
  const gestures = createGestureQueue({
    play: player.play,
    current: player.current,
    stopRotation: () => rotation.stop(),
    applyPose,
    onRestore: () => playPendingOrNext(true),
    disposed: () => state.disposed,
  });
  const idle = startIdleWatch({
    canIdle: () => !dance.active() && idleAllowed(state.vrm !== null, gestures.busy(), state.pose.role),
    gesture: (names) => gestures.gesture(names),
  });
  const talk = startTalkGestures({
    canTalk: () => !dance.active() && state.vrm !== null && !gestures.busy() && state.pose.role === "talking",
    gesture: (name) => gestures.gesture([name], "center", true),
    codeMode: () => activeVoiceSurface()?.startsWith("station") ?? false,
  });
  const stopFrames = startFrameLoop(view, state, live, () => {
    state.props?.update(player.current()?.time ?? 0);
    state.touch?.update();
  });
  const detachPointer = attachStagePointer(canvas, state, view, live, idle, gestures);
  const parts: StageParts = { state, view, live, clips, pools, player, rotation, gestures, idle, talk, dance, applyPose, stopFrames };
  const stopWatchingPhase = subscribeAgentPhase(() => {
    if (state.vrm && !gestures.busy() && !dance.active()) rotation.recheck();
  });
  void loadStage(parts, character);
  return buildStageHandle(parts, detachPointer, stopWatchingPhase);
}

/**
 * The VRoid character on a canvas: a stage mounted per character, told the
 * pose as the work state changes and each reply as it is said.
 * Rendered lazily by `VoiceAvatar` (VoiceAvatar.tsx); calls `mountStage`, `clipRole`.
 */
export default function VrmAvatar(props: VrmAvatarProps) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const stage = useRef<Stage | null>(null);
  const live = useRef<Live>(props);
  live.current = props;
  const role = clipRole(props.state, props.muted);
  const dancing = Boolean(props.dancing);
  const poseRef = useRef<{ role: ClipRole; dancing: boolean }>({ role, dancing });
  poseRef.current = { role, dancing };
  const activeRole = useRef<ClipRole>(role);

  useEffect(() => {
    if (!canvas.current) return;
    activeRole.current = poseRef.current.role;
    const mounted = mountStage(canvas.current, props.character, live, poseRef.current);
    stage.current = mounted;
    return () => {
      stage.current = null;
      mounted.dispose();
    };
  }, [props.character]);

  useEffect(() => {
    // Hold briefly when dropping from talking -> thinking so pauses between sentences don't
    // snap in and out of laptop/work poses on every gap.
    if (activeRole.current === "talking" && role === "thinking") {
      const timer = window.setTimeout(() => {
        activeRole.current = role;
        stage.current?.pose(role);
      }, TALK_PAUSE_HOLD_MS);
      return () => window.clearTimeout(timer);
    }
    activeRole.current = role;
    stage.current?.pose(role);
  }, [role]);

  useEffect(() => {
    stage.current?.dance(dancing);
  }, [dancing]);

  useEffect(() => {
    if (props.said) stage.current?.say(props.said.text, props.said.clip);
  }, [props.said?.id]);

  return <canvas ref={canvas} aria-hidden data-vrm-avatar="" className="block h-full w-full" />;
}
