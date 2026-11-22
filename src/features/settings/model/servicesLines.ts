// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * SETTINGS › SERVICES (the owner, 2026-11-21): Watchman's folder on the left, a small folder for every service and program on
 * the right, each joined to Watchman by its OWN CURVED CONNECTOR, a smooth cubic bezier like the ones in the README's system
 * diagram (`assets/readme-watchman-system.svg`). No line is shared and none is straight. Each leaves Watchman's right edge at
 * its own height (spread along the middle of the folder, so thirteen lines do not leave one point) and arrives at the middle
 * of its folder's left edge, level, so the curve flattens into the folder. The page draws them over the page's own
 * background (`ServicesPage.tsx`); there is no box behind them.
 */

export type Point = { x: number; y: number };

/** Where the connectors leave Watchman: the middle of its right edge, and how tall the folder is. */
export type Anchor = Point & { height: number };

/** A folder's left edge, in the same coordinates as the anchor: where its connector arrives (at its middle). */
export type RowBox = { id: string; left: number; top: number; height: number };

export type ServiceCurve = { id: string; d: string; x1: number; y1: number; x2: number; y2: number };

/** How much of Watchman's height the connectors leave from (the middle half). */
const SPREAD = 0.5;
/** The least a curve leans out before it bends, so a short one still curves. */
const MIN_LEAN = 36;

const round = (n: number) => Math.round(n * 10) / 10;

/**
 * One cubic bezier from `from` to the middle of each box's left edge, in the order of `boxes`. The control points sit
 * horizontally out from each end, so the curve leaves Watchman level, bends, and enters its folder level.
 */
export function curveLines(from: Anchor, boxes: readonly RowBox[]): ServiceCurve[] {
  const n = boxes.length;
  return boxes.map((box, i) => {
    const x1 = from.x;
    const y1 = n > 1 ? from.y - (from.height * SPREAD) / 2 + (from.height * SPREAD * i) / (n - 1) : from.y;
    const x2 = box.left;
    const y2 = box.top + box.height / 2;
    const lean = Math.max(MIN_LEAN, (x2 - x1) * 0.55);
    const d = `M${round(x1)},${round(y1)} C${round(x1 + lean)},${round(y1)} ${round(x2 - lean)},${round(y2)} ${round(x2)},${round(y2)}`;
    return { id: box.id, d, x1: round(x1), y1: round(y1), x2: round(x2), y2: round(y2) };
  });
}
