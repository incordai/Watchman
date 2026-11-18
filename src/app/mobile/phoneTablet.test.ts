// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The web client on a phone or tablet: the layout is decided once per page load,
// so each case loads the modules afresh.
vi.mock("../../platform/web/mode", () => ({ isWebClient: () => true }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let matches: Record<string, boolean>;

beforeEach(() => {
  vi.resetModules();
  matches = {};
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: matches[query] ?? false, addEventListener: () => {} }));
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});

afterEach(() => vi.unstubAllGlobals());

async function layout() {
  return import("./phoneLayout");
}

describe("the phone app on a tablet (the owner, 2026-10-23)", () => {
  it("takes a touch tablet up to an iPad Pro held sideways into the phone app", async () => {
    const { PHONE_QUERY } = await layout();
    expect(PHONE_QUERY).toContain("(pointer: coarse) and (hover: none) and (max-width: 1366px)");
    // A phone stays a phone.
    expect(PHONE_QUERY).toContain("(max-width: 767px)");
  });

  it("is a tablet when the phone app has a tablet's width, and not on a phone", async () => {
    let l = await layout();
    matches[l.PHONE_QUERY] = true;
    matches[l.TABLET_QUERY] = true;
    expect(l.isPhoneMode()).toBe(true);
    expect(l.isTabletMode()).toBe(true);

    vi.resetModules();
    l = await layout();
    matches = { [l.PHONE_QUERY]: true };
    expect(l.isTabletMode()).toBe(false);
  });

  it("slides a page's list in from the menu button on a tablet, as on a phone (the owner, 2026-11-01)", async () => {
    const seen: string[] = [];
    for (const tablet of [true, false]) {
      vi.resetModules();
      const l = await layout();
      matches = { [l.PHONE_QUERY]: true, [l.TABLET_QUERY]: tablet };
      const { usePhoneSplit } = await import("./phoneSplit");
      function Probe() {
        const split = usePhoneSplit();
        seen.push(`${tablet ? "tablet" : "phone"}:${split.listClass}:${split.scrim ? "scrim" : "none"}`);
        return null;
      }
      const host = document.createElement("div");
      const root = createRoot(host);
      act(() => root.render(createElement(Probe)));
      act(() => root.unmount());
    }
    expect(seen).toContain("tablet:hidden:none");
    expect(seen).toContain("phone:hidden:none");
    expect(seen.some((s) => s.includes("docked"))).toBe(false);
  });
});
