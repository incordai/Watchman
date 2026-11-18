// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * The dot grid behind the whole window (app/shell/DotGridBackdrop.tsx draws
 * it): dots on a fixed pitch that spring away from the pointer and brighten
 * near it, then settle back. Pure: the component feeds it the pointer and
 * time, and draws what it holds. Only dots that are moving or near the
 * pointer are stepped, and once every dot has settled `stepDotGrid` reports
 * it, so the component stops drawing until the pointer moves again.
 *
 * The resting dots are a CSS mask of one dot per tile (`dotMask`), and only
 * a small block of tiles around the pointer (`dotRegionAt`) is drawn on a
 * canvas, so no canvas ever covers the whole window. A tile is a dot and the
 * gap after it: its corner is the dot's top-left.
 */

/**
 * Distance between dot centres, and a dot's size, in CSS px: square dots
 * with a 2px gap, so the grid reads as pixels.
 */
export const DOT_PITCH = 6;
export const DOT_SIZE = 4;
/** How far the pointer reaches, in CSS px. */
export const DOT_REACH = 90;
/**
 * The side of the block of tiles drawn around the pointer: its reach both
 * ways plus room for the pushed dots and the ones still settling behind a
 * moving pointer, rounded up to a multiple of 4 tiles so the block (a
 * multiple of 4px) is whole device pixels at 125%, 150%, 175% and 200%
 * scaling.
 */
const REGION_ROOM = 35;
export const DOT_REGION_TILES = Math.ceil((2 * (DOT_REACH + REGION_ROOM)) / (4 * DOT_PITCH)) * 4;
/** The spring back to rest: stiffness (1/s²) and damping (1/s); a little overshoot. */
const STIFFNESS = 160;
const DAMPING = 14;
/** How hard the pointer pushes a dot at its centre, in px/s². */
const PUSH = 2600;
/** Below this offset (px), speed (px/s) and glow, a dot is at rest. */
const REST = 0.05;

export type DotGrid = {
  cols: number;
  rows: number;
  /**
   * Where the first dot's centre sits, so the grid is centred. Whole pixels,
   * so the dots' edges fall on whole pixels in the mask and on the canvas.
   */
  originX: number;
  originY: number;
  /** Per dot: offset from its place, velocity, and glow (0 at rest, 1 under the pointer). */
  x: Float32Array;
  y: Float32Array;
  vx: Float32Array;
  vy: Float32Array;
  glow: Float32Array;
  /** Dots being stepped: moving, or within reach of the pointer. */
  moving: Set<number>;
};

export function dotGridLayout(width: number, height: number): DotGrid {
  const cols = Math.max(1, Math.floor(width / DOT_PITCH) + 1);
  const rows = Math.max(1, Math.floor(height / DOT_PITCH) + 1);
  const count = cols * rows;
  return {
    cols,
    rows,
    originX: Math.floor((width - (cols - 1) * DOT_PITCH) / 2),
    originY: Math.floor((height - (rows - 1) * DOT_PITCH) / 2),
    x: new Float32Array(count),
    y: new Float32Array(count),
    vx: new Float32Array(count),
    vy: new Float32Array(count),
    glow: new Float32Array(count),
    moving: new Set(),
  };
}

/** A dot's resting place. */
export function dotHome(grid: DotGrid, index: number): { x: number; y: number } {
  return {
    x: grid.originX + (index % grid.cols) * DOT_PITCH,
    y: grid.originY + Math.floor(index / grid.cols) * DOT_PITCH,
  };
}

/** Where tile (0, 0) starts: the first dot's top-left. */
function tileOrigin(grid: DotGrid): { x: number; y: number } {
  return { x: grid.originX - DOT_SIZE / 2, y: grid.originY - DOT_SIZE / 2 };
}

/**
 * The resting dots as a CSS mask: one DOT_SIZE square in the corner of a
 * DOT_PITCH tile, repeated from `x`, `y` (px from the window's top-left), so
 * every square lands on a dot of the grid.
 */
export function dotMask(grid: DotGrid): { image: string; size: number; x: number; y: number } {
  const tile = tileOrigin(grid);
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='${DOT_PITCH}' height='${DOT_PITCH}'>` +
    `<rect width='${DOT_SIZE}' height='${DOT_SIZE}'/></svg>`;
  return {
    image: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`,
    size: DOT_PITCH,
    x: ((tile.x % DOT_PITCH) + DOT_PITCH) % DOT_PITCH,
    y: ((tile.y % DOT_PITCH) + DOT_PITCH) % DOT_PITCH,
  };
}

/**
 * A square block of whole tiles: its first column and row, its size in
 * tiles, and where it lies in px. Its edges fall on tile edges, so a mask
 * hole and a canvas over it cut no dot in two.
 */
export type DotRegion = {
  col: number;
  row: number;
  tiles: number;
  x: number;
  y: number;
  size: number;
};

/**
 * The DOT_REGION_TILES block around `point`, kept inside the grid where the
 * grid is large enough. It holds every dot the pointer at `point` reaches.
 */
export function dotRegionAt(grid: DotGrid, point: { x: number; y: number }): DotRegion {
  const tile = tileOrigin(grid);
  const tiles = DOT_REGION_TILES;
  const before = tiles / 2 - 1;
  const at = (p: number, start: number, count: number) =>
    Math.min(Math.max(0, Math.floor((p - start) / DOT_PITCH) - before), Math.max(0, count - tiles));
  const col = at(point.x, tile.x, grid.cols);
  const row = at(point.y, tile.y, grid.rows);
  return {
    col,
    row,
    tiles,
    x: tile.x + col * DOT_PITCH,
    y: tile.y + row * DOT_PITCH,
    size: tiles * DOT_PITCH,
  };
}

/**
 * Puts every moving dot outside `region` straight back to rest, so the dots
 * that move are only ever the ones drawn there.
 */
export function settleOutside(grid: DotGrid, region: DotRegion): void {
  for (const i of grid.moving) {
    const col = i % grid.cols;
    const row = Math.floor(i / grid.cols);
    const inside =
      col >= region.col && col < region.col + region.tiles && row >= region.row && row < region.row + region.tiles;
    if (inside) continue;
    grid.x[i] = 0;
    grid.y[i] = 0;
    grid.vx[i] = 0;
    grid.vy[i] = 0;
    grid.glow[i] = 0;
    grid.moving.delete(i);
  }
}

/**
 * Steps the grid by `dt` seconds with the pointer at `pointer` (null when it
 * is away). Returns whether anything is still moving.
 */
export function stepDotGrid(grid: DotGrid, pointer: { x: number; y: number } | null, dt: number): boolean {
  if (pointer) {
    // Only the dots inside the pointer's reach can feel it.
    const c0 = Math.max(0, Math.floor((pointer.x - DOT_REACH - grid.originX) / DOT_PITCH));
    const c1 = Math.min(grid.cols - 1, Math.ceil((pointer.x + DOT_REACH - grid.originX) / DOT_PITCH));
    const r0 = Math.max(0, Math.floor((pointer.y - DOT_REACH - grid.originY) / DOT_PITCH));
    const r1 = Math.min(grid.rows - 1, Math.ceil((pointer.y + DOT_REACH - grid.originY) / DOT_PITCH));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) grid.moving.add(r * grid.cols + c);
    }
  }
  for (const i of grid.moving) {
    const home = dotHome(grid, i);
    let ax = -STIFFNESS * grid.x[i]! - DAMPING * grid.vx[i]!;
    let ay = -STIFFNESS * grid.y[i]! - DAMPING * grid.vy[i]!;
    let near = 0;
    if (pointer) {
      const dx = home.x + grid.x[i]! - pointer.x;
      const dy = home.y + grid.y[i]! - pointer.y;
      const dist = Math.hypot(dx, dy);
      if (dist < DOT_REACH) {
        const f = 1 - dist / DOT_REACH;
        near = f * f;
        const inv = 1 / (dist || 1);
        ax += dx * inv * near * PUSH;
        ay += dy * inv * near * PUSH;
      }
    }
    grid.vx[i] = grid.vx[i]! + ax * dt;
    grid.vy[i] = grid.vy[i]! + ay * dt;
    grid.x[i] = grid.x[i]! + grid.vx[i]! * dt;
    grid.y[i] = grid.y[i]! + grid.vy[i]! * dt;
    grid.glow[i] = grid.glow[i]! + (near - grid.glow[i]!) * Math.min(1, dt * 10);
    const resting =
      near === 0 &&
      Math.abs(grid.x[i]!) < REST &&
      Math.abs(grid.y[i]!) < REST &&
      Math.hypot(grid.vx[i]!, grid.vy[i]!) < REST * 10 &&
      grid.glow[i]! < REST;
    if (resting) {
      grid.x[i] = 0;
      grid.y[i] = 0;
      grid.vx[i] = 0;
      grid.vy[i] = 0;
      grid.glow[i] = 0;
      grid.moving.delete(i);
    }
  }
  return grid.moving.size > 0;
}
