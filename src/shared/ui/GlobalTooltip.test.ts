// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LAYER } from "../lib/layers";
import { GlobalTooltip, SHOW_AFTER_MS, takeTitle, tooltipTarget } from "./GlobalTooltip";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const button = (title: string, text = "") => {
  const b = document.createElement("button");
  b.title = title;
  b.textContent = text;
  document.body.append(b);
  return b;
};

describe("the global tooltip", () => {
  // A pointer can arrive from a child webview without a pointerover event.
  it("shows on pointer movement from the Browser without restarting the delay", () => {
    act(() => root.render(createElement(GlobalTooltip)));
    const terminal = button("Terminal");
    act(() => {
      terminal.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
      vi.advanceTimersByTime(SHOW_AFTER_MS / 2);
      terminal.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
      vi.advanceTimersByTime(SHOW_AFTER_MS / 2);
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Terminal");
  });

  it("takes over a title: the browser's own tooltip never shows, the glass popup does", () => {
    act(() => root.render(createElement(GlobalTooltip)));
    const b = button("Context usage");
    act(() => {
      b.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    });
    expect(b.hasAttribute("title")).toBe(false);
    expect(b.dataset.tooltip).toBe("Context usage");
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(SHOW_AFTER_MS);
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Context usage");
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  // The owner, 2026-10-29: the tooltip went behind the model picker (a
  // submenu-layer popover); it must outrank menus, dialogs and toasts alike.
  it("draws over every other floating layer: menus, pickers, dialogs and toasts", () => {
    act(() => root.render(createElement(GlobalTooltip)));
    const b = button("Claude Code");
    act(() => {
      b.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      vi.advanceTimersByTime(0);
    });
    const tip = document.querySelector<HTMLElement>('[role="tooltip"]');
    let layer: HTMLElement | null = tip;
    while (layer && !layer.style.zIndex) layer = layer.parentElement;
    expect(Number(layer?.style.zIndex)).toBe(LAYER.tooltip);
    const others = Object.entries(LAYER).filter(([name]) => name !== "tooltip");
    for (const [, value] of others) expect(LAYER.tooltip).toBeGreaterThan(value);
  });

  it("shows at once on keyboard focus", () => {
    act(() => root.render(createElement(GlobalTooltip)));
    const b = button("Hands-free voice");
    act(() => {
      b.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      vi.advanceTimersByTime(0);
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Hands-free voice");
  });

  it("finds the tooltip of an element's child, and keeps an icon button's name", () => {
    const b = button("Stop");
    const icon = document.createElement("span");
    b.append(icon);
    expect(tooltipTarget(icon)).toBe(b);
    expect(takeTitle(b)).toBe("Stop");
    expect(b.getAttribute("aria-label")).toBe("Stop");
    expect(takeTitle(button("Send", "Send now")) && document.body.lastElementChild?.getAttribute("aria-label")).toBeNull();
  });
});
