// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { pathKey } from "../../../shared/lib/paths";
import {
  loadProjectGroupAssignments,
  loadProjectGroups,
  type ProjectGroup,
} from "./projectGroups";
import {
  loadPinnedProjects,
  loadProjectRailOrder,
  notifyProjectPathsChanged,
  saveProjectRailOrder,
} from "./recents";

/*
 * THE RAIL'S DRAWN ORDER, and moving a project within it without a drag:
 * the project menu's Move items (`useProjectMenu.tsx`) and the Project: Move
 * Up / Move Down shortcuts (`useListNavigation.ts` onMoveCurrentProject).
 * The rail draws Pinned, then each group in group order, then the ungrouped
 * Others (`ProjectRail.tsx`); a project only moves among the projects of its
 * own section, and one whose group was deleted counts as ungrouped, as the
 * rail draws it. The saved rail order (`recents.ts` saveProjectRailOrder)
 * keeps every other project where it was.
 */

export type RailLayout = {
  /** The saved rail order, every project once (`recents.ts` loadProjectRailOrder, synced). */
  order: readonly string[];
  pinned: readonly string[];
  groups: readonly Pick<ProjectGroup, "id">[];
  /** `pathKey(project)` to group id (`projectGroups.ts` loadProjectGroupAssignments). */
  assignments: Readonly<Record<string, string>>;
};

export type RailMove = "up" | "down" | "top" | "bottom";

/**
 * The section a project is drawn in: "pinned", a group id, or "others".
 * Called by `drawnRailOrder` and `railPeers`; calls `pathKey`.
 */
function sectionOf(path: string, layout: RailLayout, pinned: Set<string>, groupIds: Set<string>): string {
  const key = pathKey(path);
  if (pinned.has(key)) return "pinned";
  const group = layout.assignments[key];
  return group && groupIds.has(group) ? `group:${group}` : "others";
}

/**
 * The projects in the order the rail draws them: Pinned, the groups in their
 * order, then Others. Project: Previous / Next step through this. Called by
 * `useListNavigation.ts`; calls `sectionOf`.
 */
export function drawnRailOrder(layout: RailLayout): string[] {
  const pinned = new Set(layout.pinned.map(pathKey));
  const groupIds = new Set(layout.groups.map((group) => group.id));
  const sections = ["pinned", ...layout.groups.map((group) => `group:${group.id}`), "others"];
  const bySection = new Map<string, string[]>(sections.map((section) => [section, []]));
  for (const path of layout.order) bySection.get(sectionOf(path, layout, pinned, groupIds))!.push(path);
  return sections.flatMap((section) => bySection.get(section)!);
}

/**
 * The projects drawn in the same section as `path`, in rail order. Called by
 * `moveInRail` and `useProjectMenu.tsx` (which Move items to offer); calls
 * `sectionOf`.
 */
export function railPeers(path: string, layout: RailLayout): string[] {
  const pinned = new Set(layout.pinned.map(pathKey));
  const groupIds = new Set(layout.groups.map((group) => group.id));
  const section = sectionOf(path, layout, pinned, groupIds);
  return layout.order.filter((item) => sectionOf(item, layout, pinned, groupIds) === section);
}

/**
 * The saved order with `path` moved one place up or down, or to the top or
 * bottom, of its own section; null when it cannot move that way (already
 * there, or not on the rail). Called by `useProjectMenu.tsx` and
 * `useListNavigation.ts`; calls `railPeers`.
 */
export function moveInRail(path: string, move: RailMove, layout: RailLayout): string[] | null {
  const peers = railPeers(path, layout);
  const key = pathKey(path);
  const from = peers.findIndex((item) => pathKey(item) === key);
  if (from < 0) return null;
  const to =
    move === "up" ? from - 1 : move === "down" ? from + 1 : move === "top" ? 0 : peers.length - 1;
  if (to < 0 || to >= peers.length || to === from) return null;
  const moved = [...peers];
  const [item] = moved.splice(from, 1);
  moved.splice(to, 0, item!);
  // Write the section's new order back into the places its projects held.
  const inSection = new Set(peers.map(pathKey));
  let next = 0;
  return layout.order.map((entry) => (inSection.has(pathKey(entry)) ? moved[next++]! : entry));
}

/**
 * The rail's layout as saved on this machine; `order` defaults to the saved
 * rail order. Called by `moveProjectOnRail`, `useProjectMenu.tsx` and
 * `useListNavigation.ts`; calls the `recents.ts` and `projectGroups.ts` loaders.
 */
export function loadRailLayout(order: readonly string[] = loadProjectRailOrder()): RailLayout {
  return {
    order,
    pinned: loadPinnedProjects(),
    groups: loadProjectGroups(),
    assignments: loadProjectGroupAssignments(),
  };
}

/**
 * Moves `path` on the rail and saves the order, which the rail reads again
 * (`subscribeProjectPathsChanged`); false when it cannot move that way.
 * Called by `useProjectMenu.tsx` (Move items) and `useListNavigation.ts`
 * (Project: Move Up / Down); calls `loadRailLayout`, `moveInRail`,
 * `saveProjectRailOrder` and `notifyProjectPathsChanged`.
 */
export function moveProjectOnRail(path: string, move: RailMove): boolean {
  const next = moveInRail(path, move, loadRailLayout());
  if (!next) return false;
  saveProjectRailOrder(next);
  notifyProjectPathsChanged();
  return true;
}
