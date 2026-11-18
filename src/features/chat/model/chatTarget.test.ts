// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { proxyProjects, tabTarget, targetTab } from "./chatTarget";

const config = (...projects: string[]) =>
  ({ briefs: projects.map((project) => ({ project })) }) as unknown as Parameters<typeof proxyProjects>[0];

describe("proxy chat targets", () => {
  it("lists each briefed project once, in the engine's order", () => {
    expect(proxyProjects(config("D:\\work\\zeta", "C:/code/alpha", "D:\\work\\zeta"))).toEqual([
      "D:\\work\\zeta",
      "C:/code/alpha",
    ]);
  });

  it("skips a brief with no folder", () => {
    expect(proxyProjects(config("", "  ", "D:\\one"))).toEqual(["D:\\one"]);
  });
});

describe("the proxy's and the team's tabs", () => {
  it("each has a tab that reads back as who is talked to, and a chat's tab is not one", () => {
    const proxy = { kind: "proxy" as const, project: "D:\\work\\news" };
    expect(tabTarget(targetTab(proxy))).toEqual(proxy);
    expect(tabTarget(targetTab({ kind: "team" }))).toEqual({ kind: "team" });
    expect(targetTab(proxy)).not.toBe(targetTab({ kind: "proxy", project: "D:\\work\\other" }));
    expect(tabTarget("wchat-1f2e3d")).toBeNull();
    expect(tabTarget(null)).toBeNull();
    expect(tabTarget("talk:proxy:")).toBeNull();
  });
});
