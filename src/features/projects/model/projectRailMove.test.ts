// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  drawnRailOrder,
  moveInRail,
  moveProjectOnRail,
  railPeers,
  type RailLayout,
} from "./projectRailMove";
import {
  loadProjectRailOrder,
  savePinnedProjects,
  saveProjectRailOrder,
  subscribeProjectPathsChanged,
} from "./recents";

// Rail order a…f: b pinned, c and e in group G, d in a group that was deleted.
const layout: RailLayout = {
  order: ["/p/a", "/p/b", "/p/c", "/p/d", "/p/e", "/p/f"],
  pinned: ["/p/b"],
  groups: [{ id: "G" }],
  assignments: { "/p/c": "G", "/p/e": "G", "/p/d": "gone" },
};

describe("the rail's drawn order", () => {
  it("is Pinned, then each group, then Others, as the rail draws it", () => {
    expect(drawnRailOrder(layout)).toEqual(["/p/b", "/p/c", "/p/e", "/p/a", "/p/d", "/p/f"]);
  });

  it("puts a project whose group was deleted with the ungrouped ones", () => {
    expect(railPeers("/p/d", layout)).toEqual(["/p/a", "/p/d", "/p/f"]);
    expect(railPeers("/p/c", layout)).toEqual(["/p/c", "/p/e"]);
  });
});

describe("moving a project", () => {
  it("steps within its own section and leaves every other project where it was", () => {
    expect(moveInRail("/p/f", "up", layout)).toEqual(["/p/a", "/p/b", "/p/c", "/p/f", "/p/e", "/p/d"]);
    expect(moveInRail("/p/c", "down", layout)).toEqual(["/p/a", "/p/b", "/p/e", "/p/d", "/p/c", "/p/f"]);
    expect(moveInRail("/p/f", "top", layout)).toEqual(["/p/f", "/p/b", "/p/c", "/p/a", "/p/e", "/p/d"]);
    expect(moveInRail("/p/a", "bottom", layout)).toEqual(["/p/d", "/p/b", "/p/c", "/p/f", "/p/e", "/p/a"]);
  });

  it("cannot move past either end of its section, or a project not on the rail", () => {
    expect(moveInRail("/p/a", "up", layout)).toBeNull();
    expect(moveInRail("/p/e", "down", layout)).toBeNull();
    expect(moveInRail("/p/b", "down", layout)).toBeNull();
    expect(moveInRail("/p/zz", "up", layout)).toBeNull();
  });
});

describe("moving a project on this machine's rail", () => {
  it("saves the new order and tells the rail to read it again", () => {
    localStorage.clear();
    saveProjectRailOrder(["/p/a", "/p/b", "/p/c"]);
    savePinnedProjects(["/p/a"]);
    let told = 0;
    const stop = subscribeProjectPathsChanged(() => told++);
    expect(moveProjectOnRail("/p/c", "up")).toBe(true);
    stop();
    expect(loadProjectRailOrder()).toEqual(["/p/a", "/p/c", "/p/b"]);
    expect(told).toBe(1);
    // The pinned project is alone in its section, so it stays.
    expect(moveProjectOnRail("/p/a", "down")).toBe(false);
    expect(loadProjectRailOrder()).toEqual(["/p/a", "/p/c", "/p/b"]);
  });
});
