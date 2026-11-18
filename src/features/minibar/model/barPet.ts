// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { stepAlong } from "../../sessions/model/composerRunner";
import type { KaiAnimation } from "../../terminal/arcade/spritePet";

/*
 * The owner's pet on the floating bar's top edge, drawn by `ui/BarPet.tsx`
 * (shown from `ui/MiniBar.tsx`): what it is doing (`barPetAction`), the sheet
 * row that plays it (`barPetAnimation`) and how it runs and jumps
 * (`stepBarPet`, `barPetJumpY`). The bar's counterpart of the composer's
 * runner (`sessions/ui/ComposerRunner.tsx`), with no game: it just runs.
 */

/**
 * What the pet on the bar can be doing. Each one plays a row of the pet's sheet
 * (`terminal/arcade/spritePet.ts` `KAI_ANIMATIONS`), so a new thing for it to
 * do (talking with an agent, editing) is a name here and a row in
 * `ACTION_ANIMATION`. Today `barPetAction` picks "idle", "waiting" or "run",
 * and a run turns into "jump" while the pet is in the air; "wave", "working"
 * and "thinking" are mapped and waiting for something to choose them.
 */
export type MinibarPetAction = "idle" | "run" | "jump" | "wave" | "waiting" | "working" | "thinking";

/** The sheet row each action plays; "run" is the rightward row, turned left by `barPetAnimation`. */
const ACTION_ANIMATION = {
  idle: "idle",
  run: "runRight",
  jump: "jump",
  wave: "wave",
  waiting: "waiting",
  working: "working",
  thinking: "review",
} as const satisfies Record<MinibarPetAction, KaiAnimation>;

/** The animation that plays `action` with the pet facing `facing`. */
export function barPetAnimation(action: MinibarPetAction, facing: 1 | -1): KaiAnimation {
  return action === "run" && facing === -1 ? "runLeft" : ACTION_ANIMATION[action];
}

/** What the bar knows that the pet acts on. */
export type BarPetCue = {
  /** A question or an approval is waiting on the owner (`MinibarStatus.attention`). */
  attention: boolean;
  /** The system asks for less motion. */
  still: boolean;
  /**
   * What the busy agent is doing, in `hooks/useMinimizeToBar.ts` sessionDoing's
   * words ("Thinking", "Typing", "Editing", "Waiting for you"…); "" when none
   * or several are busy (`MinibarStatus.doing`).
   */
  doing?: string;
};

/**
 * What the pet does on the bar: stands meditating under reduced motion, stands
 * waiting while something waits on the owner, acts out what the agent at work
 * is doing (the owner, 2026-10-29: "it does one same run and jump, nothing
 * related to what the agent is doing"), and otherwise runs back and forth
 * (jumping now and then, `stepBarPet`).
 */
export function barPetAction({ attention, still, doing = "" }: BarPetCue): MinibarPetAction {
  if (still) return "idle";
  if (attention || doing === "Waiting for you") return "waiting";
  if (doing === "Thinking") return "thinking";
  if (doing === "Typing") return "wave";
  if (doing) return "working";
  return "run";
}

/** How fast the pet runs along the bar, px a second: an amble beside the runner's 160. */
export const BAR_PET_SPEED_PX = 70;
/** A jump's length: the jump row's 5 frames at 10 fps. */
export const BAR_PET_JUMP_MS = 500;
/** The wait between one jump and the next, picked at random between these. */
export const BAR_PET_JUMP_GAP_MIN_MS = 3000;
export const BAR_PET_JUMP_GAP_MAX_MS = 8000;

/** Where the pet is on the bar's top edge, and when it jumps next. */
export type BarPetMotion = {
  /** Distance along the track from its left end, px. */
  along: number;
  facing: 1 | -1;
  /** Time into the jump under way, ms; null on the ground. */
  jumping: number | null;
  /** Time until the next jump, ms. */
  nextJump: number;
};

/** A wait before a jump, in the jump gap's range. */
export function nextJumpGap(random: () => number = Math.random): number {
  return BAR_PET_JUMP_GAP_MIN_MS + random() * (BAR_PET_JUMP_GAP_MAX_MS - BAR_PET_JUMP_GAP_MIN_MS);
}

export function startBarPet(random: () => number = Math.random): BarPetMotion {
  return { along: 0, facing: 1, jumping: null, nextJump: nextJumpGap(random) };
}

/**
 * The pet `dtMs` later on a track `trackWidth` px long: running, turning at
 * either end, and jumping when its wait runs out (it keeps running through
 * the jump, then waits again). Standing (`running` false) it stays put and
 * lands any jump it was in.
 */
export function stepBarPet(
  motion: BarPetMotion,
  dtMs: number,
  trackWidth: number,
  running: boolean,
  random: () => number = Math.random,
): BarPetMotion {
  if (!running) return { ...motion, along: Math.min(Math.max(0, motion.along), Math.max(0, trackWidth)), jumping: null };
  const { along, facing } = stepAlong(motion.along, motion.facing, dtMs, trackWidth, BAR_PET_SPEED_PX);
  if (motion.jumping != null) {
    const jumping = motion.jumping + dtMs;
    return jumping >= BAR_PET_JUMP_MS
      ? { along, facing, jumping: null, nextJump: nextJumpGap(random) }
      : { along, facing, jumping, nextJump: motion.nextJump };
  }
  const nextJump = motion.nextJump - dtMs;
  return nextJump <= 0 ? { along, facing, jumping: 0, nextJump: 0 } : { along, facing, jumping: null, nextJump };
}

/** The pet's feet above the bar's edge `elapsedMs` into a jump that peaks at `peak` px. */
export function barPetJumpY(elapsedMs: number | null, peak: number): number {
  if (elapsedMs == null || elapsedMs <= 0 || elapsedMs >= BAR_PET_JUMP_MS) return 0;
  const t = elapsedMs / BAR_PET_JUMP_MS;
  return 4 * t * (1 - t) * peak;
}
