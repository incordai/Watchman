// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { placeProjects } from "./NotePlacePicker";

// The note place picker's Projects tab (the owner, 2026-11-03: one picker,
// Personal and Projects tabs, a note in one place only).
describe("the projects a note can move to", () => {
  beforeEach(() => localStorage.clear());
  const recents = [
    { path: "/work/alpha", openedAt: 2 },
    { path: "/work/beta", openedAt: 1 },
  ];

  it("puts the note's own project first, then the rail's projects", () => {
    const list = placeProjects(recents, undefined, "/work/beta");
    expect(list[0]).toBe("/work/beta");
    expect(list).toContain("/work/alpha");
  });

  it("lists a project once, whatever its case", () => {
    const list = placeProjects(recents, undefined, "/WORK/ALPHA");
    expect(list.filter((p) => p.toLowerCase() === "/work/alpha")).toEqual(["/WORK/ALPHA"]);
  });

  it("offers the open folder when it is a project, and never the home folder", () => {
    expect(placeProjects(recents, "/work/gamma")).toContain("/work/gamma");
    expect(placeProjects(recents, "~")).not.toContain("~");
  });
});
