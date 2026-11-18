// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { mouthOpen } from "../../model/avatar";

/** How quickly the mouth follows the voice. */
export const MOUTH_EASE = 0.45;

/** The face between frames: the blink's countdown and phase, the mouth, and when the voice was last heard. */
export type FaceState = {
  /** Seconds to the next blink, while not blinking. */
  blinkIn: number;
  /** Where in a blink it is (0..2: closing, then opening); -1 between blinks. */
  blinkPhase: number;
  mouth: number;
  lastHeard: number;
  speakingSince: number;
  wasSpeaking: boolean;
};

/**
 * A face at rest, its first blink two to six seconds away.
 * Called by `startFrameLoop` (VrmAvatar.tsx); calls `random`.
 */
export function newFace(random: () => number = Math.random): FaceState {
  return { blinkIn: 2 + random() * 4, blinkPhase: -1, mouth: 0, lastHeard: 0, speakingSince: 0, wasSpeaking: false };
}

/**
 * One frame of the mouth: eased toward how open the voice says (model/avatar.ts
 * `mouthOpen`); the "aa" value to set, 0 once nearly shut. `level` is read
 * only while speaking.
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
  return face.mouth < 0.01 ? 0 : face.mouth;
}

/**
 * One frame of the blink: closed briefly, every two to seven seconds (vidol's
 * VrmTile). The "blink" value to set while blinking, null between blinks.
 * Called by `animateModel` (VrmAvatar.tsx); calls `random` when a blink ends.
 */
export function stepBlink(face: FaceState, delta: number, random: () => number = Math.random): number | null {
  if (face.blinkPhase < 0) {
    face.blinkIn -= delta;
    if (face.blinkIn <= 0) face.blinkPhase = 0;
    return null;
  }
  face.blinkPhase += delta * 8;
  const closed = face.blinkPhase < 1 ? face.blinkPhase : Math.max(0, 2 - face.blinkPhase);
  if (face.blinkPhase >= 2) {
    face.blinkPhase = -1;
    face.blinkIn = 2 + random() * 5;
  }
  return closed;
}
