// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { computeLiveGridLayout, findNearestSlotIndex, reorderLiveTiles, type LiveTileRect } from "./liveGridLayout";

function overlaps(a: LiveTileRect, b: LiveTileRect): boolean {
  return a.x < b.x + b.w - 0.5 && a.x + a.w > b.x + 0.5 && a.y < b.y + b.h - 0.5 && a.y + a.h > b.y + 0.5;
}

describe("liveGridLayout (mobile portrait + non-overlapping + Fit-All vs Scroll)", () => {
  it("lays out tall portrait camera view on mobile with zero overlap and reserves right rail + bottom chat", () => {
    const solo = computeLiveGridLayout({
      count: 1,
      stageWidth: 375,
      stageHeight: 560,
      mobile: true,
      fitAll: false,
    });
    expect(solo.slots).toHaveLength(1);
    const t = solo.slots[0];
    // Tall portrait ratio (height > width)
    expect(t.h).toBeGreaterThan(t.w);
    // Leaves room on right for vertical rail and bottom for chat input
    expect(t.x + t.w).toBeLessThanOrEqual(375 - 50);
    expect(t.y + t.h).toBeLessThanOrEqual(560 - 50);
  });

  it("never overlaps tiles in scroll mode and enables vertical scroll when many participants join", () => {
    const many = computeLiveGridLayout({
      count: 8,
      stageWidth: 375,
      stageHeight: 540,
      mobile: true,
      fitAll: false,
      scrollY: 0,
    });
    expect(many.slots).toHaveLength(8);
    expect(many.maxScrollY).toBeGreaterThan(0);
    for (let i = 0; i < many.slots.length; i++) {
      // Portrait tiles on mobile
      expect(many.slots[i].h).toBeGreaterThan(many.slots[i].w);
      for (let j = i + 1; j < many.slots.length; j++) {
        expect(overlaps(many.slots[i], many.slots[j])).toBe(false);
      }
    }
  });

  it("shrinks every tile to fit 100% inside visible screen with zero scroll when fitAll is enabled", () => {
    const small = computeLiveGridLayout({
      count: 2,
      stageWidth: 375,
      stageHeight: 540,
      mobile: true,
      fitAll: true,
    });
    const crowd = computeLiveGridLayout({
      count: 9,
      stageWidth: 375,
      stageHeight: 540,
      mobile: true,
      fitAll: true,
    });

    expect(crowd.maxScrollY).toBe(0);
    expect(crowd.slots).toHaveLength(9);
    // More users => smaller tiles
    expect(crowd.slots[0].w * crowd.slots[0].h).toBeLessThan(small.slots[0].w * small.slots[0].h);
    for (let i = 0; i < crowd.slots.length; i++) {
      const s = crowd.slots[i];
      expect(s.y).toBeGreaterThanOrEqual(40);
      expect(s.y + s.h).toBeLessThanOrEqual(540 - 50);
      expect(s.x + s.w).toBeLessThanOrEqual(375 - 50);
      for (let j = i + 1; j < crowd.slots.length; j++) {
        expect(overlaps(s, crowd.slots[j])).toBe(false);
      }
    }
  });

  it("reorders tiles cleanly by slot index", () => {
    const slots = computeLiveGridLayout({
      count: 4,
      stageWidth: 375,
      stageHeight: 540,
      mobile: true,
      fitAll: true,
    }).slots;
    const nearest = findNearestSlotIndex(slots, slots[3].x + 10, slots[3].y + 10);
    expect(nearest).toBe(3);
    expect(reorderLiveTiles(["a", "b", "c", "d"], 0, 3)).toEqual(["b", "c", "d", "a"]);
  });
});
