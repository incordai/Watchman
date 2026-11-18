// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  KAI_ANIMATIONS,
  KAI_ATLAS,
  frameAt,
  frameIndex,
  frameRect,
  type KaiAnimation,
} from "./spritePet";

const ALL = Object.keys(KAI_ANIMATIONS) as KaiAnimation[];

describe("Kai's sprite sheet", () => {
  it("lays out each animation on its own row, with the frames the sheet draws", () => {
    const expected: Record<KaiAnimation, { row: number; frames: number }> = {
      idle: { row: 0, frames: 6 },
      runRight: { row: 1, frames: 8 },
      runLeft: { row: 2, frames: 8 },
      wave: { row: 3, frames: 4 },
      jump: { row: 4, frames: 5 },
      failed: { row: 5, frames: 8 },
      waiting: { row: 6, frames: 6 },
      working: { row: 7, frames: 6 },
      review: { row: 8, frames: 6 },
    };
    for (const animation of ALL) {
      const { row, frames } = KAI_ANIMATIONS[animation];
      expect({ row, frames }, animation).toEqual(expected[animation]);
    }
    // One animation per row, every row of the 9 used, none wider than the 8 columns.
    expect(new Set(ALL.map((id) => KAI_ANIMATIONS[id].row)).size).toBe(KAI_ATLAS.rows);
    for (const id of ALL) expect(KAI_ANIMATIONS[id].frames).toBeLessThanOrEqual(KAI_ATLAS.columns);
  });

  it("steps one frame every 1/fps seconds along the animation's row", () => {
    // working: 6 frames at 10 fps, so a new frame every 100 ms.
    expect(frameAt("working", 0)).toEqual({ sx: 0, sy: 7 * 208, sw: 192, sh: 208 });
    expect(frameAt("working", 99).sx).toBe(0);
    expect(frameAt("working", 100).sx).toBe(192);
    expect(frameAt("working", 250).sx).toBe(2 * 192);
    expect(frameAt("working", 599).sx).toBe(5 * 192);
    // idle: 5 fps, a frame every 200 ms.
    expect(frameIndex("idle", 199)).toBe(0);
    expect(frameIndex("idle", 200)).toBe(1);
  });

  it("loops back to the first frame after the last, on every row", () => {
    for (const animation of ALL) {
      const { frames, fps, row } = KAI_ANIMATIONS[animation];
      const loop = (frames * 1000) / fps;
      // A millisecond either side of a frame boundary, clear of float rounding on it.
      expect(frameIndex(animation, loop - 1), animation).toBe(frames - 1);
      expect(frameIndex(animation, loop + 1), animation).toBe(0);
      expect(frameIndex(animation, loop * 3 + 1000 / fps + 1), animation).toBe(1);
      // Never steps onto a transparent cell past the row's last frame.
      for (let ms = 0; ms < loop * 2; ms += 17) {
        const rect = frameAt(animation, ms);
        expect(rect.sx / KAI_ATLAS.frameWidth).toBeLessThan(frames);
        expect(rect.sy).toBe(row * KAI_ATLAS.frameHeight);
      }
    }
  });

  it("shows the first frame for a clock that has not started", () => {
    expect(frameIndex("jump", -50)).toBe(0);
    expect(frameIndex("jump", Number.NaN)).toBe(0);
  });

  it("wraps a frame number past the row back onto it", () => {
    expect(frameRect("wave", 5).sx).toBe(192);
    expect(frameRect("wave", -1).sx).toBe(3 * 192);
  });
});
