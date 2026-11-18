// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * How the project rail lays out its three list sections — Projects
 * (`ProjectRail.tsx`), Agents and Companies (`features/spaces/ui/SpacesRailSections.tsx`):
 * their order, which the owner drags by a section's header, and each list's
 * height in rows, dragged at its bottom edge (`RailSection.tsx` RailList). The
 * owner, 2026-10-29: "make it draggable so the user can drag to see more items,
 * the minimum is 5 items", "if any of the 3 has 0 items it goes last, and the
 * user can move all 3 up and down by dragging". Kept on this machine, as the
 * sidebar's tab order is (`features/settings/model/appearance.ts`).
 */

export type RailSectionId = "projects" | "agents" | "companies";

export const RAIL_SECTIONS: readonly RailSectionId[] = ["projects", "agents", "companies"];

/** Rows a section's list shows at least: before it scrolls, and the least it can be dragged to. */
export const RAIL_LIST_ROWS = 5;

const ORDER_KEY = "watchman.railSectionOrder";
const ROWS_KEY = (id: string) => `watchman.railSectionRows.${id}`;

const isSectionId = (value: unknown): value is RailSectionId =>
  typeof value === "string" && (RAIL_SECTIONS as readonly string[]).includes(value);

/** The order the owner last left the sections in; every section once, unknown ones dropped. */
export function loadRailSectionOrder(): RailSectionId[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(ORDER_KEY) ?? "null");
    const saved = Array.isArray(parsed) ? parsed.filter(isSectionId) : [];
    const order = [...new Set(saved)];
    for (const id of RAIL_SECTIONS) if (!order.includes(id)) order.push(id);
    return order;
  } catch {
    return [...RAIL_SECTIONS];
  }
}

export function saveRailSectionOrder(order: readonly RailSectionId[]): void {
  try {
    localStorage.setItem(ORDER_KEY, JSON.stringify(order));
  } catch {
    // private mode / quota: the order holds for this run only
  }
}

/** The sections as shown: the saved order, with the empty ones after the rest. */
export function shownRailSections(
  order: readonly RailSectionId[],
  empty: ReadonlySet<RailSectionId>,
): RailSectionId[] {
  return [...order.filter((id) => !empty.has(id)), ...order.filter((id) => empty.has(id))];
}

/**
 * The saved order after a drag moved the sections that have rows into
 * `moved`. An empty section keeps its saved place, so it comes back there
 * once it has rows again.
 */
export function withMovedSections(
  order: readonly RailSectionId[],
  moved: readonly RailSectionId[],
): RailSectionId[] {
  const shifting = new Set(moved);
  let next = 0;
  return order.map((id) => (shifting.has(id) ? moved[next++]! : id));
}

/** How many rows a section's list shows, as the owner last dragged it; never under `RAIL_LIST_ROWS`. */
export function loadRailSectionRows(id: string): number {
  try {
    const rows = Number(localStorage.getItem(ROWS_KEY(id)));
    return Number.isInteger(rows) && rows > RAIL_LIST_ROWS ? rows : RAIL_LIST_ROWS;
  } catch {
    return RAIL_LIST_ROWS;
  }
}

export function saveRailSectionRows(id: string, rows: number): void {
  try {
    localStorage.setItem(ROWS_KEY(id), String(Math.max(RAIL_LIST_ROWS, Math.round(rows))));
  } catch {
    // private mode / quota: the height holds for this run only
  }
}
