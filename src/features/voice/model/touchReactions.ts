// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { FaceExpression } from "../ui/avatar/vrmFace";

/*
 * Interactive touch reactions for the VRoid character (adapted from lobe-vidol's
 * body-zone raycasting model): tapping a part of the character maps the closest
 * humanoid bone to one of six body zones and cycles through zone-appropriate
 * clips, facial expressions, and short spoken lines.
 *
 * Pure TypeScript with zero Three.js runtime imports so all zone mapping and
 * reaction cycling can be tested directly.
 */

export type TouchArea = "head" | "arm" | "leg" | "chest" | "belly" | "buttocks";

export type TouchReaction = {
  expression: FaceExpression;
  /** Candidate .vrma clip names (without extension); first one the character has plays. */
  clips: readonly string[];
  /** Plain spoken sentence played when sounds with animations are enabled. */
  say: string;
};

/** Candidate humanoid bones tested when raycasting a touch point. */
export const TOUCH_BONES: readonly string[] = [
  "head",
  "neck",
  "leftEye",
  "rightEye",
  "jaw",
  "chest",
  "upperChest",
  "spine",
  "hips",
  "leftShoulder",
  "leftUpperArm",
  "leftLowerArm",
  "leftHand",
  "rightShoulder",
  "rightUpperArm",
  "rightLowerArm",
  "rightHand",
  "leftUpperLeg",
  "leftLowerLeg",
  "leftFoot",
  "rightUpperLeg",
  "rightLowerLeg",
  "rightFoot",
];

/** Bias weights matching lobe-vidol's bone-distance weighting (head > torso > limbs). */
export function touchBoneWeight(boneName: string): number {
  switch (boneName) {
    case "head":
    case "neck":
    case "leftEye":
    case "rightEye":
    case "jaw":
      return 2.0;
    case "chest":
    case "upperChest":
    case "spine":
    case "hips":
      return 1.5;
    case "leftUpperLeg":
    case "rightUpperLeg":
    case "leftUpperArm":
    case "rightUpperArm":
      return 1.2;
    default:
      return 1.0;
  }
}

/** Maps a VRM humanoid bone name to its touch zone, or null if unmapped. */
export function mapBoneToTouchArea(boneName: string): TouchArea | null {
  switch (boneName) {
    case "head":
    case "neck":
    case "leftEye":
    case "rightEye":
    case "jaw":
      return "head";
    case "leftShoulder":
    case "leftUpperArm":
    case "leftLowerArm":
    case "leftHand":
    case "rightShoulder":
    case "rightUpperArm":
    case "rightLowerArm":
    case "rightHand":
      return "arm";
    case "leftUpperLeg":
    case "leftLowerLeg":
    case "leftFoot":
    case "leftToes":
    case "rightUpperLeg":
    case "rightLowerLeg":
    case "rightFoot":
    case "rightToes":
      return "leg";
    case "chest":
    case "upperChest":
      return "chest";
    case "spine":
      return "belly";
    case "hips":
      return "buttocks";
    default:
      return null;
  }
}

export type Point3 = { x: number; y: number; z: number };

/**
 * Picks the closest mapped touch area for a 3D hit point given world-space
 * bone positions, weighted by `touchBoneWeight`.
 */
export function closestTouchArea(
  point: Point3,
  bonePositions: ReadonlyArray<{ bone: string; pos: Point3 }>,
): TouchArea | null {
  let bestArea: TouchArea | null = null;
  let bestScore = Infinity;
  for (const entry of bonePositions) {
    const area = mapBoneToTouchArea(entry.bone);
    if (!area) continue;
    const dx = point.x - entry.pos.x;
    const dy = point.y - entry.pos.y;
    const dz = point.z - entry.pos.z;
    const weighted = Math.hypot(dx, dy, dz) / touchBoneWeight(entry.bone);
    if (weighted < bestScore) {
      bestScore = weighted;
      bestArea = area;
    }
  }
  return bestArea;
}

/**
 * Reactions per body zone using Kira's bundled .vrma clips and plain spoken
 * sentences compatible with Watchman's TTS engine.
 */
export const TOUCH_REACTIONS: Readonly<Record<TouchArea, readonly TouchReaction[]>> = {
  head: [
    { expression: "happy", clips: ["happy_pose", "showing_affection"], say: "Hey, that feels nice." },
    { expression: "happy", clips: ["posing_cute", "laugh_small"], say: "Careful with my hair!" },
    { expression: "relaxed", clips: ["showing_affection", "relax_pose"], say: "I'm right here if you need me." },
    { expression: "angry", clips: ["shake_no", "talking_shy_pose"], say: "Hey, watch the hair!" },
  ],
  arm: [
    { expression: "happy", clips: ["wave_hello", "wave"], say: "Need a hand with something?" },
    { expression: "relaxed", clips: ["replying_with_ok", "nod_yes"], say: "Ready when you are." },
    { expression: "happy", clips: ["posing", "finger_shot"], say: "What's up?" },
  ],
  chest: [
    { expression: "surprised", clips: ["talking_shy_pose", "shrug"], say: "Whoa, personal space!" },
    { expression: "angry", clips: ["shake_no", "made_a_mistake_pose"], say: "Hey, hands off please." },
  ],
  belly: [
    { expression: "surprised", clips: ["laugh_small", "shrug"], say: "Hey, that tickles!" },
    { expression: "relaxed", clips: ["posing_for_attention", "talking_with_grace_pose"], say: "Trying to get my attention?" },
    { expression: "angry", clips: ["shake_no", "bored"], say: "Quit poking me." },
  ],
  leg: [
    { expression: "surprised", clips: ["something_got_stuck_in_right_leg", "shrug"], say: "Whoa, watch my step!" },
    { expression: "angry", clips: ["shake_no", "bored"], say: "Hey, don't trip me." },
  ],
  buttocks: [
    { expression: "surprised", clips: ["talking_shy_pose", "asking_for_forgiveness"], say: "Hey, keep it professional." },
    { expression: "angry", clips: ["shake_no", "posing_desperate_for_attention"], say: "Excuse me, hands to yourself!" },
  ],
};

/**
 * Picks a reaction for `area`, avoiding repeating `previous` when multiple
 * reactions exist.
 */
export function pickTouchReaction(
  area: TouchArea,
  previous?: TouchReaction | null,
  random: () => number = Math.random,
): TouchReaction {
  const pool = TOUCH_REACTIONS[area];
  const choices = previous && pool.length > 1 ? pool.filter((r) => r !== previous) : pool;
  return choices[Math.min(choices.length - 1, Math.floor(random() * choices.length))]!;
}
