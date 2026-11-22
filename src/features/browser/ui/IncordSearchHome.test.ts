// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { categoryColor, searchAddress } from "../model/searchHome";
import { COMING_SOON_LINE, ERASE_MS, HOLD_MS, IncordSearchHome, TYPE_MS, typedAt } from "./IncordSearchHome";

/* THE INCORD X SEARCH PAGE (the owner, 2026-11-22, a sketch and three rounds of corrections). Each test names what fails it. */

describe("typedAt", () => {
  // Fails if a hovered category does not type its topics letter by letter, hold, erase, and go round.
  it("types each topic letter by letter, holds it, erases it, then the next, round again", () => {
    const topics = ["Budget", "Market analysis"];
    expect(typedAt(topics, 0)).toBe("B");
    expect(typedAt(topics, TYPE_MS * 3)).toBe("Budg");
    expect(typedAt(topics, TYPE_MS * 6 + 10)).toBe("Budget");
    expect(typedAt(topics, TYPE_MS * 6 + HOLD_MS + ERASE_MS * 2)).toBe("Bud");
    const first = 6 * TYPE_MS + HOLD_MS + 6 * ERASE_MS;
    expect(typedAt(topics, first)).toBe("M");
    const all = first + 15 * TYPE_MS + HOLD_MS + 15 * ERASE_MS;
    expect(typedAt(topics, all)).toBe("B");
    expect(typedAt([], 500)).toBe("");
  });
});

describe("IncordSearchHome", () => {
  let host: HTMLDivElement;
  let root: Root;
  let opened: string[];

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    opened = [];
    await act(async () => root.render(createElement(IncordSearchHome, { onOpen: (target: string) => opened.push(target) })));
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const input = () => host.querySelector<HTMLInputElement>('input[aria-label="Search or enter an address"]')!;
  const type = async (text: string) => {
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(input(), text);
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const enter = () => act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));

  // Fails if the mark loses its letters, is filled in, is drawn as stick lines, or does not span the box (I to X, one
  // drawing as wide as the search box).
  it("draws INCORD and the X as one thin glass outline in the wordmark's lettering, the box's width", () => {
    const mark = host.querySelector<SVGSVGElement>("svg[data-search-wordmark]")!;
    expect(mark.getAttribute("aria-label")).toBe("Incord X");
    const ink = mark.querySelector("g.ixs-glass-ink")!;
    expect(ink.getAttribute("fill")).toBe("none");
    expect(Number(ink.getAttribute("stroke-width"))).toBeLessThan(2);
    // The six letters and the X, all filled shapes in outline, no stick lines.
    expect(ink.querySelectorAll("path")).toHaveLength(7);
    expect(ink.querySelectorAll("line")).toHaveLength(0);
    // The X's long stroke runs on past the letters (100 tall), down behind the box.
    const glyph = mark.querySelector("[data-search-x-glyph]")!;
    const ys = [...glyph.getAttribute("d")!.matchAll(/-?\d+(?:\.\d+)?,(-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
    expect(Math.max(...ys)).toBeGreaterThan(200);
    // The drawing's box runs from the I's left edge to the X's right edge: it is laid out at the search box's width.
    const [x, , w] = mark.getAttribute("viewBox")!.split(" ").map(Number);
    expect(x).toBeLessThanOrEqual(0);
    expect(x! + w!).toBeGreaterThanOrEqual(715 + 119);
    expect(mark.classList.contains("ixs-mark")).toBe(true);
  });

  // Fails if the categories are buttons in glass boxes again, or not the owner's five with General chosen.
  it("shows the five categories as plain words in one line, General chosen", () => {
    const words = [...host.querySelectorAll<HTMLButtonElement>("[data-search-category]")];
    const shown = (c: Element) => c.querySelector<HTMLElement>("[data-chip-shown]")?.dataset.chipShown;
    expect(words.map(shown)).toEqual(["General", "Finance", "Business", "Research", "Commerce"]);
    for (const word of words) {
      expect(word.classList.contains("ixs-glass")).toBe(false);
      expect(word.classList.contains("ixs-category")).toBe(true);
    }
    expect(host.querySelector(".ixs-words")).not.toBeNull();
    expect(words.filter((c) => c.getAttribute("aria-checked") === "true").map((c) => c.dataset.searchCategory)).toEqual(["general"]);
  });

  // Fails if a hovered category does not type its topics, or the box's edge does not take its colour, or it does not
  // come back to its name when the pointer leaves.
  it("types a hovered category's topics and lights the box's edge in its colour, back to rest when left", async () => {
    vi.useFakeTimers();
    try {
      const word = host.querySelector<HTMLButtonElement>('[data-search-category="finance"]')!;
      const shown = () => word.querySelector<HTMLElement>("[data-chip-shown]")!.dataset.chipShown;
      const page = host.querySelector<HTMLElement>("[data-search-home]")!;
      await act(async () => word.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
      expect(page.dataset.searchTint).toBe("finance");
      expect(page.style.getPropertyValue("--ixs-reflect")).toBe(categoryColor("finance"));
      await act(async () => vi.advanceTimersByTime(TYPE_MS * 6 + 50));
      expect(shown()).toBe("Budget");
      expect(word.querySelector(".ixs-caret")).not.toBeNull();
      await act(async () => word.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })));
      expect(shown()).toBe("Finance");
      expect(word.querySelector(".ixs-caret")).toBeNull();
      expect(page.dataset.searchTint).toBe("general");
    } finally {
      vi.useRealTimers();
    }
  });

  // Fails if words are not searched in the chosen category.
  it("searches the words in the chosen category on Enter", async () => {
    await act(async () => host.querySelector<HTMLButtonElement>('[data-search-category="finance"]')!.click());
    expect(host.querySelector('[data-search-category="finance"]')?.getAttribute("aria-checked")).toBe("true");
    await type("gold price");
    await enter();
    expect(opened).toEqual([searchAddress("gold price", "finance")]);
  });

  // Fails if the mic or AI icon gets a glass box or words again, or the AI icon does not hand the words on.
  it("has a big mic and an AI icon inside the box, no boxes, no words, and the AI icon asks with the words", async () => {
    const asked: string[] = [];
    await act(async () =>
      root.render(createElement(IncordSearchHome, { onOpen: (t: string) => opened.push(t), onAsk: (w: string) => asked.push(w) })),
    );
    const mic = host.querySelector<HTMLButtonElement>("form[role=search] [data-search-mic]")!;
    const ask = host.querySelector<HTMLButtonElement>("form[role=search] [data-search-ask]")!;
    for (const icon of [mic, ask]) {
      expect(icon.classList.contains("ixs-glass")).toBe(false);
      expect(icon.textContent?.trim()).toBe("");
      expect(icon.getAttribute("aria-label")).toBeTruthy();
    }
    await act(async () => ask.click());
    expect(asked).toEqual([]);
    await type("explain liquid glass in css");
    await act(async () => ask.click());
    expect(asked).toEqual(["explain liquid glass in css"]);
    expect(opened).toEqual([]);
  });

  // Fails if "Coming soon" goes, or its line is not typed out letter by letter after it.
  it("says Coming soon, with what it will be typed out after it", async () => {
    vi.useFakeTimers();
    try {
      // Mounted afresh under the fake clock, so the typing starts on it.
      await act(async () => root.render(null));
      await act(async () => root.render(createElement(IncordSearchHome, { onOpen: (t: string) => opened.push(t) })));
      const soon = host.querySelector("[data-coming-soon]")!;
      expect(soon.querySelector(".ixs-soon-title")?.textContent).toBe("Coming soon");
      const typed = () => soon.querySelector("[data-typed-line] .ixs-typed-text > span")!.textContent;
      // The line's room is the whole line from the start, so "Coming soon" never moves.
      expect(soon.querySelector(".ixs-typed-room")?.textContent).toBe(COMING_SOON_LINE);
      await act(async () => vi.advanceTimersByTime(TYPE_MS * 5 + 10));
      expect(COMING_SOON_LINE.startsWith(typed()!)).toBe(true);
      expect(typed()!.length).toBeGreaterThan(0);
      expect(typed()!.length).toBeLessThan(COMING_SOON_LINE.length);
      await act(async () => vi.advanceTimersByTime(TYPE_MS * COMING_SOON_LINE.length));
      expect(typed()).toBe(COMING_SOON_LINE);
    } finally {
      vi.useRealTimers();
    }
  });

  // Fails if an address typed in the search box is searched instead of opened.
  it("opens an address as it is, and nothing for an empty box", async () => {
    await enter();
    expect(opened).toEqual([]);
    await type("localhost:5173");
    await enter();
    expect(opened).toEqual(["localhost:5173"]);
  });
});
