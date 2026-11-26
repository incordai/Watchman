// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { VRM } from "@pixiv/three-vrm";

/*
 * Smooth eye & head tracking with natural micro-saccades (adapted from
 * lobe-vidol's VRMLookAtSmoother): keeps the character glancing subtly toward
 * the viewer/cursor while still, without fighting dance or walk-off clips.
 *
 * Uses pure quaternion math (zero runtime `three` imports) so tests with
 * minimal `three` mocks never trip on missing math exports.
 */

const SACCADE_MIN_INTERVAL = 0.5;
const SACCADE_CHANCE = 0.05;
const SACCADE_RADIUS_DEG = 4.0;
const SMOOTH_FACTOR = 4.0;
const MAX_TRACK_DEG = 45.0;
const MAX_EYE_YAW_DEG = 18.0;
const MAX_EYE_PITCH_DEG = 12.0;

export type LookAtState = {
  yawDamped: number;
  pitchDamped: number;
  saccadeYaw: number;
  saccadePitch: number;
  saccadeTimer: number;
  /** Optional pointer offset in normalized stage coords (-1..1). */
  pointerX: number;
  pointerY: number;
  pointerActive: boolean;
};

export function newLookAt(): LookAtState {
  return {
    yawDamped: 0,
    pitchDamped: 0,
    saccadeYaw: 0,
    saccadePitch: 0,
    saccadeTimer: 0,
    pointerX: 0,
    pointerY: 0,
    pointerActive: false,
  };
}

/** Computes desired yaw/pitch degrees from pointer offset + gentle camera gaze. */
export function targetAngles(state: Pick<LookAtState, "pointerActive" | "pointerX" | "pointerY">): { yaw: number; pitch: number } {
  if (!state.pointerActive) return { yaw: 0, pitch: 0 };
  const clampedX = Math.max(-1, Math.min(1, state.pointerX));
  const clampedY = Math.max(-1, Math.min(1, state.pointerY));
  return {
    yaw: Math.max(-MAX_TRACK_DEG, Math.min(MAX_TRACK_DEG, clampedX * 22)),
    pitch: Math.max(-MAX_TRACK_DEG, Math.min(MAX_TRACK_DEG, clampedY * 14)),
  };
}

/** Advances damped gaze and micro-saccades for one frame. */
export function stepLookAtValues(
  state: LookAtState,
  delta: number,
  enabled: boolean,
  random: () => number = Math.random,
): { headYawRad: number; headPitchRad: number; eyeYawDeg: number; eyePitchDeg: number } {
  const goal = enabled ? targetAngles(state) : { yaw: 0, pitch: 0 };
  const k = 1.0 - Math.exp(-SMOOTH_FACTOR * Math.max(0, delta));
  state.yawDamped += (goal.yaw - state.yawDamped) * k;
  state.pitchDamped += (goal.pitch - state.pitchDamped) * k;

  if (enabled) {
    state.saccadeTimer += delta;
    if (state.saccadeTimer > SACCADE_MIN_INTERVAL && random() < SACCADE_CHANCE) {
      state.saccadeYaw = (2.0 * random() - 1.0) * SACCADE_RADIUS_DEG;
      state.saccadePitch = (2.0 * random() - 1.0) * SACCADE_RADIUS_DEG;
      state.saccadeTimer = 0;
    }
  } else {
    state.saccadeYaw = 0;
    state.saccadePitch = 0;
  }

  const eyeYawDeg = Math.max(-MAX_EYE_YAW_DEG, Math.min(MAX_EYE_YAW_DEG, state.yawDamped * 0.55 + state.saccadeYaw));
  const eyePitchDeg = Math.max(-MAX_EYE_PITCH_DEG, Math.min(MAX_EYE_PITCH_DEG, state.pitchDamped * 0.55 + state.saccadePitch));
  const degToRad = Math.PI / 180;
  return {
    headYawRad: state.yawDamped * 0.35 * degToRad,
    headPitchRad: -state.pitchDamped * 0.35 * degToRad,
    eyeYawDeg,
    eyePitchDeg,
  };
}

/** YXZ Euler `(pitch, yaw, 0)` to quaternion `[x, y, z, w]`. */
function yxzToQuat(pitch: number, yaw: number): [number, number, number, number] {
  const cx = Math.cos(pitch * 0.5);
  const sx = Math.sin(pitch * 0.5);
  const cy = Math.cos(yaw * 0.5);
  const sy = Math.sin(yaw * 0.5);
  return [sx * cy, cx * sy, -sx * sy, cx * cy];
}

/** Multiplies `a` by `b` and slerps `a` slightly toward the result. */
function nudgeQuaternion(
  q: { x: number; y: number; z: number; w: number; set: (x: number, y: number, z: number, w: number) => void },
  pitch: number,
  yaw: number,
  blend: number,
) {
  const [bx, by, bz, bw] = yxzToQuat(pitch, yaw);
  const { x: ax, y: ay, z: az, w: aw } = q;
  // Target = a * b
  let tx = ax * bw + aw * bx + ay * bz - az * by;
  let ty = ay * bw + aw * by + az * bx - ax * bz;
  let tz = az * bw + aw * bz + ax * by - ay * bx;
  let tw = aw * bw - ax * bx - ay * by - az * bz;
  let dot = ax * tx + ay * ty + az * tz + aw * tw;
  if (dot < 0) {
    tx = -tx;
    ty = -ty;
    tz = -tz;
    tw = -tw;
    dot = -dot;
  }
  const rx = ax + (tx - ax) * blend;
  const ry = ay + (ty - ay) * blend;
  const rz = az + (tz - az) * blend;
  const rw = aw + (tw - aw) * blend;
  const len = Math.hypot(rx, ry, rz, rw) || 1;
  q.set(rx / len, ry / len, rz / len, rw / len);
}

/**
 * Applies smooth gaze + head turn + micro-saccades onto `vrm` after the
 * animation mixer has posed the skeleton and before `vrm.update(delta)`.
 */
export function applyLookAtFrame(
  state: LookAtState,
  vrm: VRM,
  delta: number,
  enabled: boolean,
): void {
  const step = stepLookAtValues(state, delta, enabled);
  if (enabled && (Math.abs(step.headYawRad) > 0.001 || Math.abs(step.headPitchRad) > 0.001)) {
    const head = vrm.humanoid?.getNormalizedBoneNode?.("head") ?? vrm.humanoid?.getRawBoneNode?.("head");
    if (head?.quaternion && typeof head.quaternion.set === "function") {
      nudgeQuaternion(head.quaternion, step.headPitchRad, step.headYawRad, 0.45);
    }
  }
  const applier = (vrm.lookAt as { applier?: { applyYawPitch?: (yaw: number, pitch: number) => void } } | undefined)?.applier;
  if (applier && typeof applier.applyYawPitch === "function") {
    applier.applyYawPitch(step.eyeYawDeg, step.eyePitchDeg);
  }
}
