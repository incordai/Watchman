// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { mouthOpen } from "../../model/avatar";
import { momentForReply, type Moment } from "../../model/gestures";
import { callFor } from "../../model/gestureTone";

/** How quickly the mouth follows the voice. */
export const MOUTH_EASE = 0.45;
/** How quickly facial expression weights fade in and out. */
export const EXPRESSION_EASE = 0.22;
/** Default duration (ms) a triggered facial expression stays active before easing back to neutral. */
export const EXPRESSION_HOLD_MS = 4500;

/** Standard VRM 1.0 / 0.x facial expression preset names. */
export type FaceExpression = "neutral" | "happy" | "angry" | "sad" | "surprised" | "relaxed";

/** Expression presets driven by the face controller (neutral is the zeroed baseline). */
export const EMOTION_EXPRESSIONS: readonly Exclude<FaceExpression, "neutral">[] = [
  "happy",
  "angry",
  "sad",
  "surprised",
  "relaxed",
];

const EMPTY_WEIGHTS: Record<Exclude<FaceExpression, "neutral">, number> = {
  happy: 0,
  angry: 0,
  sad: 0,
  surprised: 0,
  relaxed: 0,
};

/** The face between frames: the blink's countdown and phase, the mouth, active emotion, and when the voice was last heard. */
export type FaceState = {
  /** Seconds to the next blink, while not blinking. */
  blinkIn: number;
  /** Where in a blink it is (0..2: closing, then opening); -1 between blinks. */
  blinkPhase: number;
  mouth: number;
  lastHeard: number;
  speakingSince: number;
  wasSpeaking: boolean;
  expression: FaceExpression;
  expressionUntil: number;
  pendingExpression: { preset: FaceExpression; until: number } | null;
  weights: Record<Exclude<FaceExpression, "neutral">, number>;
};

/**
 * A face at rest, its first blink two to six seconds away.
 * Called by `startFrameLoop` (VrmAvatar.tsx); calls `random`.
 */
export function newFace(random: () => number = Math.random): FaceState {
  return {
    blinkIn: 2 + random() * 4,
    blinkPhase: -1,
    mouth: 0,
    lastHeard: 0,
    speakingSince: 0,
    wasSpeaking: false,
    expression: "neutral",
    expressionUntil: 0,
    pendingExpression: null,
    weights: { ...EMPTY_WEIGHTS },
  };
}

/**
 * Activates a facial expression for `durationMs` (0 = stay until changed).
 * If a blink is mid-closure, waits until the eyes open before applying the
 * expression so eye shapes do not collide (matching vidol's AutoBlink).
 */
export function setExpression(
  face: FaceState,
  preset: FaceExpression,
  durationMs: number = EXPRESSION_HOLD_MS,
  now: number = performance.now(),
): void {
  if (preset === "neutral") {
    face.pendingExpression = null;
    face.expression = "neutral";
    face.expressionUntil = 0;
    return;
  }
  const until = durationMs > 0 ? now + durationMs : 0;
  if (face.blinkPhase >= 0) {
    face.pendingExpression = { preset, until };
    return;
  }
  face.pendingExpression = null;
  face.expression = preset;
  face.expressionUntil = until;
}

/**
 * Advances active facial expression timers and eases all expression weights.
 * Returns the updated weights to push to `vrm.expressionManager`.
 */
export function stepExpressions(
  face: FaceState,
  now: number = performance.now(),
): Readonly<Record<Exclude<FaceExpression, "neutral">, number>> {
  if (face.expression !== "neutral" && face.expressionUntil > 0 && now >= face.expressionUntil) {
    face.expression = "neutral";
    face.expressionUntil = 0;
  }
  for (const key of EMOTION_EXPRESSIONS) {
    const target = face.expression === key ? 1 : 0;
    const next = face.weights[key] + (target - face.weights[key]) * EXPRESSION_EASE;
    face.weights[key] = next < 0.01 && target === 0 ? 0 : next > 0.99 && target === 1 ? 1 : next;
  }
  return face.weights;
}

const MOMENT_EXPRESSIONS: Partial<Record<Moment, FaceExpression>> = {
  greet: "happy",
  agree: "happy",
  success: "happy",
  celebrate: "happy",
  laugh: "happy",
  giggle: "happy",
  apologize: "sad",
  refuse: "angry",
  unsure: "surprised",
  ask: "surprised",
};

const CLIP_EXPRESSIONS: Readonly<Record<string, FaceExpression>> = {
  wave_hello: "happy",
  wave_hello_left_hand: "happy",
  wave: "happy",
  nod_yes: "happy",
  replying_with_ok: "happy",
  happy_pose: "happy",
  ex_happy: "happy",
  cheer: "happy",
  cheer_jump: "happy",
  clap: "happy",
  victory: "happy",
  victory_with_both_hands: "happy",
  victory_with_one_hand: "happy",
  showing_affection: "happy",
  posing_cute: "happy",
  laugh_big: "happy",
  laugh_small: "happy",
  dance_groove: "happy",
  dancing: "happy",
  relax_pose: "relaxed",
  idle_relaxed: "relaxed",
  sitting_down_showing_affection: "relaxed",
  asking_for_forgiveness: "sad",
  made_a_mistake_pose: "sad",
  bored: "sad",
  shake_no: "angry",
  shrug: "surprised",
  asking_you_your_decision: "surprised",
  talking_shy_pose: "surprised",
};

/** Best facial expression for a clip name (without .vrma), or `"neutral"` when none fits. */
export function expressionForClip(clip: string | null | undefined): FaceExpression {
  if (!clip) return "neutral";
  const key = clip.split(/[\\/]/).pop()?.replace(/\.vrma$/i, "").toLowerCase() ?? "";
  return CLIP_EXPRESSIONS[key] ?? "neutral";
}

/** Best facial expression for a spoken reply's words/tone, or `"neutral"`. */
export function expressionForReply(text: string, clip?: string | null): FaceExpression {
  const fromClip = expressionForClip(clip);
  if (fromClip !== "neutral") return fromClip;
  if (!text) return "neutral";
  const call = callFor(text);
  if (call?.kind === "tone") {
    switch (call.tone) {
      case "grief":
        return "sad";
      case "serious":
        return "angry";
      case "good":
      case "party":
        return "happy";
      case "surprised":
        return "surprised";
      case "ponder":
      case "explain":
        return "relaxed";
    }
  }
  const moment = call?.kind === "moment" ? call.moment : momentForReply(text);
  return (moment && MOMENT_EXPRESSIONS[moment]) || "neutral";
}

/**
 * One frame of the mouth: eased toward how open the voice says (model/avatar.ts
 * `mouthOpen`); the "aa" value to set, 0 once nearly shut. `level` is read
 * only while speaking. Scaled down while an emotion expression is active so
 * smiles and mouth shapes stay natural together.
 * Called by `animateModel` (VrmAvatar.tsx); calls `level`, `mouthOpen`.
 */
export function stepMouth(face: FaceState, speaking: boolean, level: () => number, now: number): number {
  if (speaking && !face.wasSpeaking) face.speakingSince = now;
  face.wasSpeaking = speaking;
  const heard = speaking ? level() : 0;
  if (heard >= 0.04) face.lastHeard = now;
  const target = mouthOpen({
    speaking,
    level: heard,
    unheardMs: now - Math.max(face.lastHeard, face.speakingSince),
    seconds: now / 1000,
  });
  face.mouth += (target - face.mouth) * MOUTH_EASE;
  if (face.mouth < 0.01) return 0;
  return face.expression === "neutral" ? face.mouth : face.mouth * 0.55;
}

/**
 * One frame of the blink: closed briefly, every two to seven seconds (vidol's
 * VrmTile). Paused while a non-neutral facial expression is active so blinks
 * never fight expression eye shapes. The "blink" value to set while blinking,
 * null between blinks.
 * Called by `animateModel` (VrmAvatar.tsx); calls `random` when a blink ends.
 */
export function stepBlink(face: FaceState, delta: number, random: () => number = Math.random): number | null {
  if (face.blinkPhase < 0) {
    if (face.expression !== "neutral") return null;
    face.blinkIn -= delta;
    if (face.blinkIn <= 0) face.blinkPhase = 0;
    return null;
  }
  face.blinkPhase += delta * 8;
  const closed = face.blinkPhase < 1 ? face.blinkPhase : Math.max(0, 2 - face.blinkPhase);
  if (face.blinkPhase >= 2) {
    face.blinkPhase = -1;
    face.blinkIn = 2 + random() * 5;
    if (face.pendingExpression) {
      face.expression = face.pendingExpression.preset;
      face.expressionUntil = face.pendingExpression.until;
      face.pendingExpression = null;
    }
  }
  return closed;
}
