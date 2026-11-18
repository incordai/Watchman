// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Search } from "../../shared/ui/icons";
import { RailBrandMenu } from "./RailPageMenu";

/*
 * In a short window the rail's menu gives way before anything runs off the rail
 * (the owner, 2026-11-04): its rows scroll, the brand row stays. Measured for
 * real at the smallest window in the browser; here, that the classes doing it stay.
 */
describe("the rail's menu in a short window", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const items = [{ label: "Search", icon: Search, onClick: () => undefined, ariaLabel: "Search" }];
  const render = (folded: boolean) =>
    act(() => root.render(createElement(RailBrandMenu, { items, folded, onFold: () => undefined })));

  it("shrinks as a whole, with its brand row kept whole", () => {
    render(false);
    const menu = host.firstElementChild!;
    expect(menu.className).toContain("min-h-0");
    expect(menu.className).not.toContain("shrink-0");
    expect(menu.firstElementChild!.className).toContain("shrink-0");
  });

  it("scrolls its rows while unfolded, and not while folded to icons", () => {
    render(false);
    const rows = () => host.querySelector("button[aria-label='Search']")!.closest("div.flex-col")!;
    expect(rows().className).toContain("overflow-y-auto");
    render(true);
    expect(host.querySelector("[inert] div.flex-col")!.className).toContain("overflow-y-hidden");
  });
});
