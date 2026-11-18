// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CacheMeter } from "./CacheMeter";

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
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const warm = { warm: true, label: "Cache warm · 42 min left", detail: "Claude Opus 5.5 · last request 18 min ago" };

describe("the cache circle", () => {
  it("is red while warm and blue when cold, named for screen readers, with no native title", () => {
    act(() => root.render(createElement(CacheMeter, { cache: warm })));
    const dot = container.querySelector<HTMLElement>("[data-cache]")!;
    expect(dot.dataset.cache).toBe("warm");
    expect(dot.className).toContain("bg-red-400");
    expect(dot.getAttribute("aria-label")).toBe("Cache warm · 42 min left, Claude Opus 5.5 · last request 18 min ago");
    expect(container.querySelector("[title]")).toBeNull();
    act(() => root.render(createElement(CacheMeter, { cache: { ...warm, warm: false, label: "Cache cold" } })));
    expect(container.querySelector<HTMLElement>("[data-cache]")!.className).toContain("bg-sky-400");
  });

  it("shows the context meter's two-line popup on hover: the state, then the model and the last request", () => {
    act(() => root.render(createElement(CacheMeter, { cache: warm })));
    expect(document.body.textContent).not.toContain("Claude Opus 5.5");
    const meter = container.firstElementChild!;
    act(() => {
      meter.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    });
    expect(document.body.textContent).toContain("Cache warm · 42 min left");
    expect(document.body.textContent).toContain("Claude Opus 5.5 · last request 18 min ago");
    act(() => {
      meter.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    });
    expect(document.body.textContent).not.toContain("Claude Opus 5.5");
  });
});
