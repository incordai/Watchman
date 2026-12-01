// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { checkServices, SERVICES, type ServiceChecks } from "./services";

const checks = (over: Partial<Record<keyof ServiceChecks, boolean | "throws">>): ServiceChecks => {
  const one = (key: keyof ServiceChecks) => async () => {
    const v = over[key] ?? false;
    if (v === "throws") throw new Error("down");
    return v;
  };
  return { engine: one("engine"), webReader: one("webReader"), incode: one("incode"), inagent: one("inagent"), insi: one("insi") };
};

describe("Settings › Services", () => {
  it("lists every Incord service the website shows, in its order", () => {
    expect(SERVICES.map((s) => s.name)).toEqual([
      "Inmem",
      "Incode",
      "Inbrowse",
      "Inagent",
      "Insi",
      "Inveda",
      "Inlang",
      "Manthan",
    ]);
    expect(SERVICES.every((s) => s.tagline.length > 0)).toBe(true);
  });

  it("says connected only where Watchman's own check says so", async () => {
    const states = await checkServices(checks({ engine: true, webReader: false, incode: true, inagent: true, insi: true }));
    expect(states.inmem.connected).toBe(true);
    expect(states.incode.connected).toBe(true);
    expect(states.inagent.connected).toBe(true);
    expect(states.insi.connected).toBe(true);
    expect(states.inbrowse.connected).toBe(false);
    expect(states.inbrowse.note).toMatch(/not connected/i);
  });

  it("counts a check that fails as not connected, never as connected", async () => {
    const states = await checkServices(checks({ engine: "throws", inagent: "throws", insi: "throws" }));
    expect(states.inmem.connected).toBe(false);
    expect(states.inagent.connected).toBe(false);
    expect(states.insi.connected).toBe(false);
  });

  it("never claims a service Watchman has no connection for yet", async () => {
    const states = await checkServices(checks({ engine: true, webReader: true, incode: true, inagent: true, insi: true }));
    for (const id of ["inveda", "inlang", "manthan"] as const) {
      expect(states[id].connected).toBe(false);
      expect(states[id].note).toMatch(/not in watchman yet/i);
    }
  });
});
