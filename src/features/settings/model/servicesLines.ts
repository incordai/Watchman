// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * SETTINGS › SERVICES (the owner, 2026-11-20): Watchman on the left, every other service on the right, each joined to
 * Watchman by its OWN STRAIGHT LINE: no curve, no line shared with another, no box inside a side box. The line runs from one
 * point on Watchman to the left edge of the service's box, at its middle; the page draws them over a box that holds both
 * sides (`ServicesPage.tsx`).
 */

export type Point = { x: number; y: number };

/** A service's box, in the same coordinates as the point the lines start from. */
export type RowBox = { id: string; left: number; top: number; height: number };

export type ServiceLine = { id: string; x1: number; y1: number; x2: number; y2: number };

/** One straight line from `from` to the middle of each row's left edge, in the order of `rows`. */
export function fanLines(from: Point, rows: readonly RowBox[]): ServiceLine[] {
  return rows.map((row) => ({ id: row.id, x1: from.x, y1: from.y, x2: row.left, y2: row.top + row.height / 2 }));
}

/**
 * Whether a line stays clear of every row's box but its own: it ends on its row's left edge, so it crosses another's only if
 * it enters that box's span before reaching its own edge. Used by the tests to hold "no line through a box".
 */
export function crossesAnother(line: ServiceLine, rows: readonly (RowBox & { width: number })[]): boolean {
  return rows.some((row) => {
    if (row.id === line.id) return false;
    const right = row.left + row.width;
    const slope = (line.y2 - line.y1) / (line.x2 - line.x1 || 1);
    for (let x = Math.max(row.left, Math.min(line.x1, line.x2)); x <= Math.min(right, Math.max(line.x1, line.x2)); x += 1) {
      const y = line.y1 + slope * (x - line.x1);
      if (y > row.top && y < row.top + row.height) return true;
    }
    return false;
  });
}
