// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InboxSource } from "../model/inboxFilters";
import { InboxSourceTabs, sourceStripLayout } from "./InboxSourceTabs";

const SOURCES: InboxSource[] = ["github", "linear", "jira", "gitlab", "azuredevops"];
/** The five named tabs side by side, as the hidden copy measures them. */
const LABELLED = 330;

let host: HTMLDivElement;
let root: Root;
/** The strip's width, as the layout reads it. */
let stripWidth = 0;
const observers: (() => void)[] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // happy-dom lays nothing out: the strip and its hidden copy get the sizes a
  // pane of that width would give them.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.sourceStrip != null ? stripWidth : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.getAttribute("aria-hidden") === "true" && this.className.includes("w-max") ? LABELLED : 0;
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {
        observers.push(() => this.callback());
      }
      observe() {}
      disconnect() {}
    },
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  observers.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function render(width: number, selected: InboxSource, onSelect = vi.fn()) {
  stripWidth = width;
  act(() =>
    root.render(createElement(InboxSourceTabs, { sources: SOURCES, selected, onSelect })),
  );
  return onSelect;
}

/** The pane is dragged to a new width: the strip's ResizeObserver fires. */
function resize(width: number) {
  stripWidth = width;
  act(() => observers.forEach((fire) => fire()));
}

const tabs = () => [...host.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]')];
const names = () => tabs().map((tab) => tab.getAttribute("aria-label") ?? tab.textContent);
const more = () => host.querySelector<HTMLButtonElement>('button[aria-label="More inbox sources"]');

it("shows the names when the pane is wide enough for them", () => {
  render(400, "github");
  expect(names()).toEqual(["GitHub", "Linear", "Jira", "GitLab", "ADO"]);
  expect(tabs().every((tab) => tab.querySelector("span")?.textContent)).toBe(true);
  expect(more()).toBeNull();
});

it("goes to icons, named by tooltip and label, when the names would overlap", () => {
  render(400, "github");
  resize(200);
  expect(tabs()).toHaveLength(5);
  for (const tab of tabs()) {
    expect(tab.textContent).toBe("");
    expect(tab.title).toBe(tab.getAttribute("aria-label"));
  }
  expect(names()).toEqual(["GitHub", "Linear", "Jira", "GitLab", "ADO"]);
  expect(more()).toBeNull();
  // Wide again: names back.
  resize(400);
  expect(tabs()[0].textContent).toBe("GitHub");
});

it("keeps the selected one and what fits when even icons don't, the rest behind +", () => {
  const onSelect = render(80, "jira");
  // 80px: two icons and the "+".
  expect(names()).toEqual(["GitHub", "Jira"]);
  expect(tabs().find((tab) => tab.getAttribute("aria-selected") === "true")?.title).toBe("Jira");
  expect(more()).not.toBeNull();

  act(() => more()!.click());
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  expect(items.map((item) => item.textContent)).toEqual(["Linear", "GitLab", "ADO"]);
  act(() => items[1].click());
  expect(onSelect).toHaveBeenCalledWith("gitlab");
});

it("never lays out more than the strip holds", () => {
  for (let width = 1; width <= 400; width++) {
    const layout = sourceStripLayout(SOURCES, "azuredevops", width, LABELLED);
    expect(layout.shown).toContain("azuredevops");
    expect([...layout.shown, ...layout.more].sort()).toEqual([...SOURCES].sort());
    if (layout.mode === "labels") {
      expect(LABELLED).toBeLessThanOrEqual(width);
    } else {
      const buttons = layout.shown.length + (layout.more.length ? 1 : 0);
      // Only one tab (the selected) may be wider than the strip, at a width
      // too small for anything.
      if (layout.shown.length > 1 || layout.more.length === 0) {
        expect(buttons * 24 + (buttons - 1)).toBeLessThanOrEqual(width);
      }
    }
  }
});
