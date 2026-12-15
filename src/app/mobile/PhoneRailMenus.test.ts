// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhoneRailMenus } from "./PhoneRailMenus";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes(text));

describe("the phone drawer's three menus", () => {
  it("opens the Agents and Company studio pages directly with no inline + or settings popovers", () => {
    const onOpenSpace = vi.fn();
    act(() =>
      root.render(createElement(PhoneRailMenus, { project: createElement("span", null, "incord-code"), onOpenSpace })),
    );
    expect(container.textContent).toContain("incord-code");

    act(() => button("Agents")!.click());
    expect(onOpenSpace).toHaveBeenCalledWith({ kind: "agents-studio" });

    act(() => button("Company")!.click());
    expect(onOpenSpace).toHaveBeenCalledWith({ kind: "company-studio" });
  });

  it("has no Agents or Company button where they are not offered", () => {
    act(() => root.render(createElement(PhoneRailMenus, { project: createElement("span", null, "incord-code") })));
    expect(button("Agents")).toBeUndefined();
    expect(button("Company")).toBeUndefined();
    expect(container.textContent).toContain("incord-code");
  });
});
