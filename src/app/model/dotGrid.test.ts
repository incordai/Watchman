// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  DOT_PITCH,
  DOT_REACH,
  DOT_REGION_TILES,
  DOT_SIZE,
  dotGridLayout,
  dotHome,
  dotMask,
  dotRegionAt,
  settleOutside,
  stepDotGrid,
} from "./dotGrid";

const STEP = 1 / 60;

describe("the dot grid", () => {
  it("covers the window on a fixed pitch, centred", () => {
    const grid = dotGridLayout(160, 100);
    expect(grid.cols).toBe(Math.floor(160 / DOT_PITCH) + 1);
    expect(grid.rows).toBe(Math.floor(100 / DOT_PITCH) + 1);
    const first = dotHome(grid, 0);
    const last = dotHome(grid, grid.cols * grid.rows - 1);
    expect(first.x).toBeCloseTo(160 - last.x);
    expect(first.y).toBeCloseTo(100 - last.y);
    expect(dotHome(grid, 1).x - first.x).toBe(DOT_PITCH);
  });

  it("puts every dot on whole pixels, centred to within a pixel, at any window size", () => {
    for (const [w, h] of [[163, 101], [1001, 767], [4, 3]] as const) {
      const grid = dotGridLayout(w, h);
      const first = dotHome(grid, 0);
      const last = dotHome(grid, grid.cols * grid.rows - 1);
      expect(Number.isInteger(first.x - DOT_SIZE / 2) && Number.isInteger(first.y - DOT_SIZE / 2)).toBe(true);
      expect(Math.abs(first.x - (w - last.x))).toBeLessThanOrEqual(1);
      expect(Math.abs(first.y - (h - last.y))).toBeLessThanOrEqual(1);
    }
  });

  it("masks one dot per tile, repeated from where the grid's dots lie, and no dot beyond them", () => {
    for (const [w, h] of [[160, 100], [163, 104], [1002, 768]] as const) {
      const grid = dotGridLayout(w, h);
      const mask = dotMask(grid);
      expect(mask.size).toBe(DOT_PITCH);
      const svg = decodeURIComponent(mask.image);
      expect(svg).toContain(`width='${DOT_PITCH}' height='${DOT_PITCH}'`);
      expect(svg).toContain(`<rect width='${DOT_SIZE}' height='${DOT_SIZE}'/>`);
      // The mask's squares start every DOT_PITCH from (x, y): each dot's top-left is one of them.
      const first = dotHome(grid, 0);
      const last = dotHome(grid, grid.cols * grid.rows - 1);
      for (const home of [first, last, dotHome(grid, grid.cols + 1)]) {
        expect(Math.abs((home.x - DOT_SIZE / 2 - mask.x) % DOT_PITCH)).toBe(0);
        expect(Math.abs((home.y - DOT_SIZE / 2 - mask.y) % DOT_PITCH)).toBe(0);
      }
      // The squares just outside the grid fall wholly outside the window, so the mask shows only the grid's dots.
      expect(first.x - DOT_SIZE / 2 - DOT_PITCH + DOT_SIZE).toBeLessThanOrEqual(0);
      expect(last.x - DOT_SIZE / 2 + DOT_PITCH).toBeGreaterThanOrEqual(w);
      expect(first.y - DOT_SIZE / 2 - DOT_PITCH + DOT_SIZE).toBeLessThanOrEqual(0);
      expect(last.y - DOT_SIZE / 2 + DOT_PITCH).toBeGreaterThanOrEqual(h);
    }
  });

  it("draws near the pointer in a block of whole tiles that holds every dot it reaches", () => {
    const grid = dotGridLayout(1600, 1000);
    for (const pointer of [{ x: 800, y: 500 }, { x: 3, y: 2 }, { x: 1599, y: 999 }, { x: 37, y: 911 }]) {
      const region = dotRegionAt(grid, pointer);
      expect(region.tiles).toBe(DOT_REGION_TILES);
      expect(region.size).toBe(DOT_REGION_TILES * DOT_PITCH);
      // Small: about the pointer's reach both ways, never the window.
      expect(region.size).toBeLessThanOrEqual(2 * DOT_REACH + 100);
      // Its corner is a dot's top-left, so its edges cut no dot in two.
      const corner = dotHome(grid, region.row * grid.cols + region.col);
      expect(region.x).toBe(corner.x - DOT_SIZE / 2);
      expect(region.y).toBe(corner.y - DOT_SIZE / 2);
      // Inside the grid.
      expect(region.col + region.tiles).toBeLessThanOrEqual(grid.cols);
      expect(region.row + region.tiles).toBeLessThanOrEqual(grid.rows);
      // Every dot the pointer moves lies in it.
      const fresh = dotGridLayout(1600, 1000);
      stepDotGrid(fresh, pointer, STEP);
      expect(fresh.moving.size).toBeGreaterThan(0);
      for (const i of fresh.moving) {
        const col = i % fresh.cols;
        const row = Math.floor(i / fresh.cols);
        expect(col >= region.col && col < region.col + region.tiles).toBe(true);
        expect(row >= region.row && row < region.row + region.tiles).toBe(true);
      }
    }
  });

  it("puts the dots left outside the drawn block straight back to rest", () => {
    const grid = dotGridLayout(1600, 1000);
    for (let t = 0; t < 10; t++) stepDotGrid(grid, { x: 300, y: 300 }, STEP);
    const before = [...grid.moving];
    expect(before.length).toBeGreaterThan(0);
    // The pointer jumps far away: the old dots are outside the new block.
    const region = dotRegionAt(grid, { x: 1300, y: 800 });
    stepDotGrid(grid, { x: 1300, y: 800 }, STEP);
    settleOutside(grid, region);
    for (const i of before) {
      expect(grid.moving.has(i)).toBe(false);
      expect([grid.x[i], grid.y[i], grid.vx[i], grid.vy[i], grid.glow[i]]).toEqual([0, 0, 0, 0, 0]);
    }
    // The dots by the pointer keep moving.
    expect(grid.moving.size).toBeGreaterThan(0);
  });

  it("pushes the dots near the pointer away and lights them, leaving far ones at rest", () => {
    const grid = dotGridLayout(800, 600);
    const near = 5 * grid.cols + 5;
    const home = dotHome(grid, near);
    const far = grid.cols * grid.rows - 1;
    for (let t = 0; t < 10; t++) stepDotGrid(grid, { x: home.x + 10, y: home.y }, STEP);
    // Pushed away from the pointer (it sits to the dot's right).
    expect(grid.x[near]).toBeLessThan(0);
    expect(grid.glow[near]).toBeGreaterThan(0.3);
    expect(grid.moving.has(far)).toBe(false);
    expect(grid.x[far]).toBe(0);
  });

  it("only ever steps the dots in the pointer's reach", () => {
    const grid = dotGridLayout(1600, 1000);
    stepDotGrid(grid, { x: 800, y: 500 }, STEP);
    const span = Math.ceil((2 * DOT_REACH) / DOT_PITCH) + 2;
    expect(grid.moving.size).toBeLessThanOrEqual(span * span);
  });

  it("settles every dot back to rest once the pointer leaves, and then reports nothing moving", () => {
    const grid = dotGridLayout(800, 600);
    for (let t = 0; t < 20; t++) stepDotGrid(grid, { x: 400, y: 300 }, STEP);
    expect(grid.moving.size).toBeGreaterThan(0);
    let moving = true;
    let steps = 0;
    while (moving && steps < 600) {
      moving = stepDotGrid(grid, null, STEP);
      steps += 1;
    }
    expect(moving).toBe(false);
    expect(grid.moving.size).toBe(0);
    expect(Math.max(...grid.x.map(Math.abs), ...grid.y.map(Math.abs), ...grid.glow)).toBe(0);
    // Within a few seconds, so the drawing loop does stop.
    expect(steps * STEP).toBeLessThan(5);
  });
});
