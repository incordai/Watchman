// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  BAR_PET_JUMP_GAP_MAX_MS,
  BAR_PET_JUMP_GAP_MIN_MS,
  BAR_PET_JUMP_MS,
  BAR_PET_SPEED_PX,
  barPetAction,
  barPetAnimation,
  barPetJumpY,
  nextJumpGap,
  startBarPet,
  stepBarPet,
  type MinibarPetAction,
} from "./barPet";

describe("what the pet on the bar does", () => {
  it("runs while nothing waits on the owner", () => {
    expect(barPetAction({ attention: false, still: false })).toBe("run");
  });

  it("stands waiting while something waits on the owner", () => {
    expect(barPetAction({ attention: true, still: false })).toBe("waiting");
  });

  it("stands meditating under reduced motion, whatever else is going on", () => {
    expect(barPetAction({ attention: false, still: true })).toBe("idle");
    expect(barPetAction({ attention: true, still: true })).toBe("idle");
  });

  // The owner, 2026-10-29: "it does one same run and jump, nothing related to
  // what the agent is doing". In sessionDoing's words (useMinimizeToBar.ts).
  it("acts out what the agent at work is doing", () => {
    const doing = (what: string) => barPetAction({ attention: false, still: false, doing: what });
    expect(doing("Thinking")).toBe("thinking");
    expect(doing("Editing")).toBe("working");
    expect(doing("Running")).toBe("working");
    expect(doing("Typing")).toBe("wave");
    expect(doing("Waiting for you")).toBe("waiting");
    expect(doing("")).toBe("run");
    expect(barPetAction({ attention: false, still: true, doing: "Editing" })).toBe("idle");
  });
});

describe("the sheet row each action plays", () => {
  it("runs the way the pet faces", () => {
    expect(barPetAnimation("run", 1)).toBe("runRight");
    expect(barPetAnimation("run", -1)).toBe("runLeft");
  });

  it("maps every action to a row of the pet's sheet", () => {
    const rows: Record<MinibarPetAction, string> = {
      idle: "idle",
      run: "runRight",
      jump: "jump",
      wave: "wave",
      waiting: "waiting",
      working: "working",
      thinking: "review",
    };
    for (const [action, animation] of Object.entries(rows)) {
      expect(barPetAnimation(action as MinibarPetAction, 1)).toBe(animation);
      // Only a run turns with the pet.
      if (action !== "run") expect(barPetAnimation(action as MinibarPetAction, -1)).toBe(animation);
    }
  });
});

describe("the pet's run along the bar", () => {
  const never = () => 1;

  it("waits a jump gap in range before its first jump", () => {
    expect(nextJumpGap(() => 0)).toBe(BAR_PET_JUMP_GAP_MIN_MS);
    expect(nextJumpGap(() => 1)).toBe(BAR_PET_JUMP_GAP_MAX_MS);
    expect(startBarPet(() => 0)).toEqual({ along: 0, facing: 1, jumping: null, nextJump: BAR_PET_JUMP_GAP_MIN_MS });
  });

  it("runs at its speed and turns at either end", () => {
    let motion = startBarPet(never);
    motion = stepBarPet(motion, 1000, 200, true, never);
    expect(motion.along).toBe(BAR_PET_SPEED_PX);
    expect(motion.facing).toBe(1);
    motion = stepBarPet(motion, 1000, 100, true, never);
    expect(motion).toMatchObject({ along: 100, facing: -1 });
    motion = stepBarPet(motion, 2000, 100, true, never);
    expect(motion).toMatchObject({ along: 0, facing: 1 });
  });

  it("jumps when its wait runs out, keeps running through the jump, then waits again", () => {
    let motion = { ...startBarPet(never), nextJump: 50 };
    motion = stepBarPet(motion, 60, 500, true, never);
    expect(motion.jumping).toBe(0);
    const along = motion.along;
    motion = stepBarPet(motion, BAR_PET_JUMP_MS / 2, 500, true, never);
    expect(motion.jumping).toBe(BAR_PET_JUMP_MS / 2);
    expect(motion.along).toBeGreaterThan(along);
    motion = stepBarPet(motion, BAR_PET_JUMP_MS / 2, 500, true, () => 0);
    expect(motion.jumping).toBeNull();
    expect(motion.nextJump).toBe(BAR_PET_JUMP_GAP_MIN_MS);
  });

  it("stays put standing, landing any jump it was in", () => {
    const motion = { along: 40, facing: -1 as const, jumping: 120, nextJump: 0 };
    expect(stepBarPet(motion, 500, 200, false)).toEqual({ ...motion, jumping: null });
    // A bar narrower than where it stood keeps it on the bar.
    expect(stepBarPet(motion, 16, 10, false).along).toBe(10);
  });

  it("rises and falls through a jump, on the edge outside one", () => {
    expect(barPetJumpY(null, 14)).toBe(0);
    expect(barPetJumpY(0, 14)).toBe(0);
    expect(barPetJumpY(BAR_PET_JUMP_MS / 2, 14)).toBe(14);
    expect(barPetJumpY(BAR_PET_JUMP_MS / 4, 14)).toBeCloseTo(10.5);
    expect(barPetJumpY(BAR_PET_JUMP_MS, 14)).toBe(0);
  });
});
