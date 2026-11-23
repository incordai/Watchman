// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * SETTINGS › SERVICES (the owner's sketch, 2026-11-22): Watchman's folder at the TOP, in the middle; below it three
 * groups, Software on the LEFT, the Incord services in the CENTRE, the AI providers on the RIGHT, so the whole map fits on
 * one page. Each item is joined to Watchman by its OWN CURVED CONNECTOR, a smooth cubic bezier like the ones in the README's
 * system diagram (`assets/readme-watchman-system.svg`). No line is shared and none is straight.
 *
 * WHERE A LINE LEAVES: the Software lines leave Watchman's left side, the AI providers' its right side, the services' its
 * bottom, each at its own point spread along the middle half of that side (thirteen lines never leave one point).
 * WHERE IT ARRIVES: at the middle of the folder's OUTER side (`enter`), coming in level, so a line runs down the gutter beside
 * its column and never crosses another folder. The page draws them over its own background (`ServicesPage.tsx`).
 */

export type Point = { x: number; y: number };

/** Watchman's folder, in the stage's coordinates. */
export type HubBox = { left: number; top: number; width: number; height: number };

/** The side of Watchman a line leaves from. */
export type HubSide = "left" | "bottom" | "right";

/** An item's folder, in the same coordinates: the side of Watchman its line leaves, and the folder side it arrives at. */
export type ItemBox = { id: string; from: HubSide; enter: "left" | "right"; left: number; top: number; width: number; height: number };

export type ServiceCurve = { id: string; d: string; x1: number; y1: number; x2: number; y2: number };

/** How much of a side the lines leaving it are spread over (the middle half). */
const SPREAD = 0.5;
/** The least a curve leans out of Watchman before it bends, so a short one still curves. */
const MIN_LEAN = 36;
/** How far out beside a folder a line comes in level: inside the gutter between two columns. */
const ENTER_LEAN = 40;

const round = (n: number) => Math.round(n * 10) / 10;

/** Where on Watchman's `side` the `i`th of `n` lines leaves, spread along the middle half of that side. */
function leaving(hub: HubBox, side: HubSide, i: number, n: number): Point {
  const at = (start: number, length: number) => (n > 1 ? start + (length * (1 - SPREAD)) / 2 + (length * SPREAD * i) / (n - 1) : start + length / 2);
  if (side === "bottom") return { x: at(hub.left, hub.width), y: hub.top + hub.height };
  return { x: side === "left" ? hub.left : hub.left + hub.width, y: at(hub.top, hub.height) };
}

/**
 * One cubic bezier for each box, in the order of `boxes`: out of Watchman's side (level from the left or right side,
 * straight down from the bottom), then into the middle of the box's outer side, level.
 */
export function curveLines(hub: HubBox, boxes: readonly ItemBox[]): ServiceCurve[] {
  const count = (side: HubSide) => boxes.filter((box) => box.from === side).length;
  const seen: Record<HubSide, number> = { left: 0, bottom: 0, right: 0 };
  return boxes.map((box) => {
    const { x: x1, y: y1 } = leaving(hub, box.from, seen[box.from]++, count(box.from));
    const x2 = box.enter === "left" ? box.left : box.left + box.width;
    const y2 = box.top + box.height / 2;
    const out =
      box.from === "bottom"
        ? { x: x1, y: y1 + Math.max(MIN_LEAN, (y2 - y1) * 0.5) }
        : { x: x1 + (box.from === "left" ? -1 : 1) * Math.max(MIN_LEAN, Math.abs(x2 - x1) * 0.5), y: y1 };
    const into = { x: x2 + (box.enter === "left" ? -ENTER_LEAN : ENTER_LEAN), y: y2 };
    const d = `M${round(x1)},${round(y1)} C${round(out.x)},${round(out.y)} ${round(into.x)},${round(into.y)} ${round(x2)},${round(y2)}`;
    return { id: box.id, d, x1: round(x1), y1: round(y1), x2: round(x2), y2: round(y2) };
  });
}
