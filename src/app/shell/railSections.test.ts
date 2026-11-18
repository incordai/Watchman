// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import {
  loadRailSectionOrder,
  loadRailSectionRows,
  RAIL_LIST_ROWS,
  saveRailSectionOrder,
  saveRailSectionRows,
  shownRailSections,
  withMovedSections,
} from "./railSections";

afterEach(() => localStorage.clear());

describe("the rail's section order", () => {
  // The owner, 2026-10-29: "if any of the 3 has 0 items it goes last".
  it("shows the empty sections after the rest, each group in the saved order", () => {
    expect(shownRailSections(["agents", "projects", "companies"], new Set(["agents"]))).toEqual([
      "projects",
      "companies",
      "agents",
    ]);
    expect(shownRailSections(["companies", "agents", "projects"], new Set(["companies", "agents"]))).toEqual([
      "projects",
      "companies",
      "agents",
    ]);
  });

  it("moves the dragged sections and leaves an empty one where it was saved", () => {
    // Agents is empty and shown last; Projects is dragged under Companies.
    expect(withMovedSections(["projects", "agents", "companies"], ["companies", "projects"])).toEqual([
      "companies",
      "agents",
      "projects",
    ]);
    // Once Agents has rows it is back in its saved place, between the two.
    expect(shownRailSections(["companies", "agents", "projects"], new Set())).toEqual(["companies", "agents", "projects"]);
  });

  it("reads back the saved order, and mends one that is damaged", () => {
    saveRailSectionOrder(["companies", "projects", "agents"]);
    expect(loadRailSectionOrder()).toEqual(["companies", "projects", "agents"]);
    localStorage.setItem("watchman.railSectionOrder", JSON.stringify(["agents", "nope", "agents"]));
    expect(loadRailSectionOrder()).toEqual(["agents", "projects", "companies"]);
    localStorage.setItem("watchman.railSectionOrder", "{not json");
    expect(loadRailSectionOrder()).toEqual(["projects", "agents", "companies"]);
  });
});

describe("a section's height in rows", () => {
  // The owner, 2026-10-29: "the minimum is 5 items".
  it("is never under five rows", () => {
    expect(loadRailSectionRows("projects")).toBe(RAIL_LIST_ROWS);
    saveRailSectionRows("projects", 8);
    expect(loadRailSectionRows("projects")).toBe(8);
    saveRailSectionRows("projects", 2);
    expect(loadRailSectionRows("projects")).toBe(RAIL_LIST_ROWS);
    localStorage.setItem("watchman.railSectionRows.agents", "3.5");
    expect(loadRailSectionRows("agents")).toBe(RAIL_LIST_ROWS);
  });
});
