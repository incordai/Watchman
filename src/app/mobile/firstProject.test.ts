// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { firstProject } from "./firstProject";

describe("a phone with no project yet (the owner, 2026-10-23: Android opened on the Projects panel)", () => {
  it("opens the desktop's most recently used project", () => {
    expect(firstProject(["~"], ["D:/Projects/incord-code", "D:/Projects/watchman"])).toBe("D:/Projects/incord-code");
  });

  it("skips what is not a project, such as home or a drive", () => {
    expect(firstProject(["~"], ["~", "D:", "D:/Projects/watchman"])).toBe("D:/Projects/watchman");
  });

  it("leaves a phone that already has a project where it is", () => {
    expect(firstProject(["D:/Projects/watchman", "~"], ["D:/Projects/incord-code"])).toBeNull();
    expect(firstProject(["~", "D:/Projects/watchman"], ["D:/Projects/incord-code"])).toBeNull();
  });

  it("does nothing while the desktop lists no project", () => {
    expect(firstProject(["~"], [])).toBeNull();
  });
});
