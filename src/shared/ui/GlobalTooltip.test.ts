// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
