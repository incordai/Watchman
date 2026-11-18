// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KAI_ATLAS, type KaiAnimation } from "../arcade/spritePet";
import { KaiSprite } from "./KaiSprite";
import { markWebClient, resetWebMode } from "../../../platform/web/mode";

/** Animation frames the page asked for, run by hand with `frame(time)`. */
const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;

function frame(time: number) {
  const due = [...frames.values()];
  frames.clear();
  act(() => {
    for (const run of due) run(time);
  });
}

function reducedMotion(on: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: on && query.includes("prefers-reduced-motion"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.set(id, run);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  reducedMotion(false);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  frames.clear();
  vi.unstubAllGlobals();
});

function show(animation: KaiAnimation, size = 26) {
  act(() => root.render(createElement(KaiSprite, { animation, size })));
}

const kai = () => host.querySelector<HTMLElement>('[role="img"]')!;

/** The sheet cell on screen, read back from the background position. */
function shownCell() {
  const [x, y] = kai().style.backgroundPosition.split(" ").map((part) => Number.parseFloat(part));
  return {
    column: Math.round(((x ?? 0) / 100) * (KAI_ATLAS.columns - 1)),
    row: Math.round(((y ?? 0) / 100) * (KAI_ATLAS.rows - 1)),
  };
}

describe("Kai on screen", () => {
  // Ravi replaced Kai (the owner, 2026-10-27): a phone that saved Kai shows Ravi.
  it("shows Ravi on the phone when the saved choice is the retired Kai", () => {
    markWebClient();
    localStorage.setItem("watchman.pet", "kai");
    try {
      show("idle", 26);
      expect(kai().getAttribute("aria-label")).toBe("Ravi, meditating");
      expect(kai().dataset.pet).toBe("ravi");
      expect(kai().style.backgroundImage).toContain("sprites/ravi/spritesheet.webp");
    } finally {
      localStorage.removeItem("watchman.pet");
      resetWebMode();
    }
  });

  it("is an image named for what he is doing, scaled from the whole sheet", () => {
    show("idle", 26);
    expect(kai().getAttribute("aria-label")).toBe("Ravi, meditating");
    expect(kai().style.backgroundImage).toContain("sprites/ravi/spritesheet.webp");
    expect(kai().style.backgroundSize).toBe("800% 900%");
    expect(kai().style.imageRendering).toBe("pixelated");
    expect(kai().style.height).toBe("26px");
    expect(kai().style.width).toBe("24px");
  });

  it("is hidden from screen readers when decorative", () => {
    act(() => root.render(createElement(KaiSprite, { animation: "idle", size: 20, decorative: true })));
    const sprite = host.firstElementChild!;
    expect(sprite.getAttribute("aria-hidden")).toBe("true");
    expect(sprite.getAttribute("role")).toBeNull();
    expect(sprite.getAttribute("aria-label")).toBeNull();
  });

  it("plays the animation's row frame by frame and loops", () => {
    show("working"); // row 7, 6 frames at 10 fps
    expect(shownCell()).toEqual({ column: 0, row: 7 });
    frame(1_000);
    frame(1_250);
    expect(shownCell()).toEqual({ column: 2, row: 7 });
    frame(1_550);
    expect(shownCell()).toEqual({ column: 5, row: 7 });
    frame(1_650);
    expect(shownCell()).toEqual({ column: 0, row: 7 });
  });

  it("starts a new animation on its own first frame", () => {
    show("working");
    frame(0);
    frame(320);
    expect(shownCell()).toEqual({ column: 3, row: 7 });
    show("jump");
    expect(shownCell()).toEqual({ column: 0, row: 4 });
    expect(kai().getAttribute("aria-label")).toBe("Ravi, jumping for joy");
  });

  it("holds the first frame, still, when the system asks for less motion", () => {
    reducedMotion(true);
    show("working");
    frame(1_000);
    frame(1_250);
    expect(shownCell()).toEqual({ column: 0, row: 7 });
    // Not merely painted still: no frame loop runs at all.
    expect(frames.size).toBe(0);
  });

  it("stops asking for frames once unmounted", () => {
    show("idle");
    expect(frames.size).toBe(1);
    act(() => root.unmount());
    expect(frames.size).toBe(0);
    root = createRoot(host);
  });

  it("stops while the window is hidden and picks up when it shows again", () => {
    show("idle");
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    frame(100);
    expect(frames.size).toBe(0);
    hidden.mockReturnValue(false);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(frames.size).toBe(1);
  });
});
