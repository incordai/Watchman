// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveComposerRunner, saveMinibarPet } from "../../settings/model/settings";
import { KAI_ATLAS } from "../../terminal/arcade/spritePet";
import { BarPet } from "./BarPet";

/** Animation frames the bar asked for, run by hand with `frame(time)`. */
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
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  frames.clear();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show(attention = false) {
  act(() => root.render(createElement(BarPet, { width: 322, attention, gap: 8 })));
}

const sprite = () => host.querySelector<HTMLElement>("[data-bar-pet] > div")!;
const shownX = () => Number(/translate3d\((-?[\d.]+)px/.exec(sprite().style.transform)?.[1]);
const shownY = () => Number(/translate3d\(-?[\d.]+px, (-?[\d.]+)px/.exec(sprite().style.transform)?.[1]);

/** The sheet row on screen, read back from the background position. */
const shownRow = () => {
  const y = Number.parseFloat(sprite().style.backgroundPosition.split(" ")[1] ?? "0");
  return Math.round((y / 100) * (KAI_ATLAS.rows - 1));
};

describe("the pet on the bar's top edge", () => {
  it("draws the picked pet's sheet, one frame filling the sprite", () => {
    show();
    expect(sprite().style.backgroundImage).toContain("sprites/ravi/spritesheet.webp");
    expect(sprite().style.backgroundSize).toBe("800% 900%");
    expect(sprite().style.imageRendering).toBe("pixelated");
    // Decorative: the bar's own label says what is going on.
    expect(host.querySelector("[data-bar-pet]")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("stands on the pill: the strip gives back the column's gap and the frame's empty bottom", async () => {
    // SPEC CHANGED 2026-11-11: Extra large is the default pet size now; this checks the Normal
    // geometry, so it asks for Normal (the other sizes are covered just below).
    localStorage.setItem("watchman.petSize", "normal");
    (await import("../../sessions/model/composerRunner")).applyPetSize();
    show();
    const strip = host.querySelector<HTMLElement>("[data-bar-pet]")!;
    // Normal pet size, 20 % bigger since 2026-11-11 (43 × 1.56): a 67 px frame, a 30 px jump
    // (0.45 of it), feet 3 px above its bottom (10/208 of it); the strip's margin is unchanged.
    expect(sprite().style.height).toBe("67px");
    expect(strip.style.height).toBe("97px");
    expect(strip.style.marginBottom).toBe("-11px");
  });

  // The owner, 2026-10-29: the bar's pet is drawn at the size picked in
  // Settings › Pet, the same as the composer's runner, at every size.
  it.each(["normal", "large", "extra-large"])("is the composer runner's size at %s", async (id) => {
    localStorage.setItem("watchman.petSize", id);
    const runner = await import("../../sessions/model/composerRunner");
    runner.applyPetSize();
    show();
    expect(sprite().style.height).toBe(`${runner.RUNNER_SIZE}px`);
  });

  it("runs along the edge frame by frame, on the run row", () => {
    show();
    frame(1_000);
    const start = shownX();
    expect(sprite().dataset.barPetAction).toBe("run");
    expect(shownRow()).toBe(1);
    frame(1_050);
    frame(1_100);
    expect(shownX()).toBeGreaterThan(start);
    expect(shownY()).toBe(0);
  });

  it("jumps now and then, rising off the edge on the jump row", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    show();
    // Steps are capped at 100 ms, so 3 s of frames reach the first jump.
    let now = 0;
    frame(now);
    while (now < 3_100) frame((now += 100));
    frame((now += 100));
    expect(sprite().dataset.barPetAction).toBe("jump");
    expect(shownRow()).toBe(4);
    expect(shownY()).toBeLessThan(0);
  });

  it("stands waiting while something waits on the owner", () => {
    show(true);
    frame(1_000);
    const at = shownX();
    frame(1_100);
    frame(1_200);
    expect(shownX()).toBe(at);
    expect(sprite().dataset.barPetAction).toBe("waiting");
    expect(shownRow()).toBe(6);
  });

  it("stands meditating under reduced motion, with no frame loop at all", () => {
    reducedMotion(true);
    show();
    expect(sprite().dataset.barPetAction).toBe("idle");
    expect(shownRow()).toBe(0);
    expect(frames.size).toBe(0);
  });

  it("stops asking for frames once unmounted", () => {
    show();
    expect(frames.size).toBe(1);
    act(() => root.unmount());
    expect(frames.size).toBe(0);
    root = createRoot(host);
  });

  it("stops while the window is hidden and picks up when it shows again", () => {
    show();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    frame(100);
    expect(frames.size).toBe(0);
    hidden.mockReturnValue(false);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(frames.size).toBe(1);
  });

  // The owner, 2026-10-29: its own show/hide in Appearance, apart from the composer's mascot.
  it("is not there while Pet on the minimized bar is off in Settings, and comes back with it", () => {
    saveMinibarPet(false);
    show();
    expect(host.innerHTML).toBe("");
    expect(frames.size).toBe(0);
    act(() => saveMinibarPet(true));
    expect(host.querySelector("[data-bar-pet]")).not.toBeNull();
  });

  // The owner, 2026-10-29: one pet per worker, saying when it is done or needs you.
  it("shows one pet per agent, with a bubble for the one done and the one waiting", () => {
    act(() =>
      root.render(
        createElement(BarPet, {
          width: 322,
          attention: false,
          gap: 8,
          agents: [
            { id: "a", title: "Fix login", doing: "Editing", done: false },
            { id: "b", title: "Ship docs", doing: "Done", done: true },
            { id: "c", title: "Deploy", doing: "Waiting for you", done: false },
          ],
        }),
      ),
    );
    const sprites = host.querySelectorAll("[data-bar-pet] > div");
    expect(sprites).toHaveLength(3);
    const bubbles = [...host.querySelectorAll("[data-bar-pet-bubble]")].map((b) => b.textContent);
    expect(bubbles).toEqual(["Done: Ship docs", "Needs you: Deploy"]);
    frame(1_000);
    expect([...sprites].map((s) => (s as HTMLElement).dataset.barPetAction)).toEqual(["working", "wave", "waiting"]);
  });

  it("stays when only the composer's mascot is turned off", () => {
    saveComposerRunner(false);
    show();
    expect(host.querySelector("[data-bar-pet]")).not.toBeNull();
  });

  it("follows the setting changed in another window, through storage", () => {
    show();
    localStorage.setItem("watchman.minibarPet", "0");
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: "watchman.minibarPet" })));
    expect(host.innerHTML).toBe("");
  });
});
