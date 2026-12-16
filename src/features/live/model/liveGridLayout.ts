// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Non-overlapping tile layout engine for WatchmanLiveStage.
 *
 * Supports two deterministic modes:
 *   1. Scroll mode (`fitAll = false`, mobile default):
 *      - Tall portrait camera tiles (`w < h`) that never overlap.
 *      - Each participant claims the next empty grid cell; extra participants
 *        flow smoothly below the fold (`maxScrollY > 0`) for vertical scrolling.
 *   2. Fit-All mode (`fitAll = true`):
 *      - Automatically shrinks every participant window to fit 100% inside the
 *        visible stage with zero scroll (`maxScrollY === 0`) and zero overlap.
 */

export interface LiveTileRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LiveGridLayoutResult {
  slots: LiveTileRect[];
  cols: number;
  rows: number;
  contentHeight: number;
  maxScrollY: number;
  clampedScrollY: number;
}

export interface LiveGridLayoutParams {
  count: number;
  stageWidth: number;
  stageHeight: number;
  mobile: boolean;
  fitAll: boolean;
  scrollY?: number;
}

/** Pick `(cols, rows)` for Fit-All so all `count` tiles fill the visible box with balanced aspect ratio. */
export function chooseFitAllGrid(
  count: number,
  usableW: number,
  usableH: number,
  portrait: boolean,
): { cols: number; rows: number } {
  if (count <= 1) return { cols: 1, rows: 1 };
  if (count === 2) return portrait ? { cols: 1, rows: 2 } : { cols: 2, rows: 1 };

  const targetAspect = portrait ? 0.72 : 1.33; // w/h ideal ratio
  let bestCols = 1;
  let bestRows = count;
  let bestScore = -Infinity;

  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const cellW = usableW / cols;
    const cellH = usableH / rows;
    if (cellW < 36 || cellH < 36) continue;
    const area = cellW * cellH;
    const aspect = cellW / Math.max(1, cellH);
    const ratioPenalty = Math.max(aspect / targetAspect, targetAspect / aspect);
    const emptySlots = cols * rows - count;
    const score = area / (ratioPenalty * (1 + emptySlots * 0.12));
    if (score > bestScore) {
      bestScore = score;
      bestCols = cols;
      bestRows = rows;
    }
  }
  return { cols: bestCols, rows: bestRows };
}

/** Compute non-overlapping tile rectangles for `count` participants. */
export function computeLiveGridLayout(params: LiveGridLayoutParams): LiveGridLayoutResult {
  const { count, stageWidth, stageHeight, mobile, fitAll } = params;
  if (count <= 0) {
    return { slots: [], cols: 1, rows: 0, contentHeight: stageHeight, maxScrollY: 0, clampedScrollY: 0 };
  }

  const gap = mobile ? 8 : 12;
  const padLeft = mobile ? 10 : 14;
  // On mobile, all controls sit in a vertical right rail (46px) and chat sits at the bottom (54px).
  const padRight = mobile ? 56 : 14;
  const padTop = mobile ? 44 : 46;
  const padBottom = mobile ? 56 : 60;

  const usableW = Math.max(110, stageWidth - padLeft - padRight);
  const usableH = Math.max(140, stageHeight - padTop - padBottom);
  const portrait = mobile || usableW < usableH;

  if (fitAll) {
    const { cols, rows } = chooseFitAllGrid(count, usableW, usableH, portrait);
    const cellW = Math.max(40, (usableW - gap * (cols - 1)) / cols);
    const cellH = Math.max(40, (usableH - gap * (rows - 1)) / rows);
    const slots: LiveTileRect[] = [];
    for (let i = 0; i < count; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      slots.push({
        x: padLeft + col * (cellW + gap),
        y: padTop + row * (cellH + gap),
        w: cellW,
        h: cellH,
      });
    }
    return {
      slots,
      cols,
      rows,
      contentHeight: stageHeight,
      maxScrollY: 0,
      clampedScrollY: 0,
    };
  }

  // Scroll mode: tall portrait tiles on mobile, clean non-overlapping grid on desktop, flowing downward.
  const cols = mobile ? (count === 1 ? 1 : 2) : count === 1 ? 1 : count <= 4 ? 2 : 3;
  const rows = Math.ceil(count / cols);
  const rawCellW = Math.max(88, (usableW - gap * (cols - 1)) / cols);
  const cellW = !mobile && count === 1 ? Math.min(rawCellW, Math.round(usableH * 1.65)) : rawCellW;
  const cellH = mobile
    ? count === 1
      ? Math.max(Math.min(usableH, cellW * 1.42), Math.min(usableH, 260))
      : Math.max(150, Math.min(usableH * 0.62, Math.round(cellW * 1.42)))
    : count === 1
      ? usableH
      : Math.max(150, Math.min(usableH, Math.round(cellW * 0.68)));

  const gridHeight = rows * cellH + Math.max(0, rows - 1) * gap;
  const contentHeight = padTop + gridHeight + padBottom;
  const maxScrollY = Math.max(0, contentHeight - stageHeight);
  const clampedScrollY = Math.max(0, Math.min(maxScrollY, params.scrollY ?? 0));
  const rowOriginX = !mobile && count === 1 ? padLeft + (usableW - cellW) * 0.5 : padLeft;
  const rowOriginY = maxScrollY === 0 && gridHeight < usableH ? padTop + (usableH - gridHeight) * 0.5 : padTop;

  const slots: LiveTileRect[] = [];
  for (let i = 0; i < count; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    slots.push({
      x: rowOriginX + col * (cellW + gap),
      y: rowOriginY + row * (cellH + gap) - clampedScrollY,
      w: cellW,
      h: cellH,
    });
  }

  return {
    slots,
    cols,
    rows,
    contentHeight,
    maxScrollY,
    clampedScrollY,
  };
}

/** Reorder an item from `fromIndex` to `toIndex` immutably. */
export function reorderLiveTiles<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length
  ) {
    return [...items];
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

/** Find which slot center is closest to `(px, py)` for drag-to-reorder. */
export function findNearestSlotIndex(slots: readonly LiveTileRect[], px: number, py: number): number {
  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    const cx = s.x + s.w * 0.5;
    const cy = s.y + s.h * 0.5;
    const d = Math.hypot(px - cx, py - cy);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}
