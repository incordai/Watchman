// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveComposerRunner } from "../../settings/model/settings";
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

  it("stands on the pill: the strip gives back the column's gap and the frame's empty bottom", () => {
    show();
    const strip = host.querySelector<HTMLElement>("[data-bar-pet]")!;
    // Normal pet size: a 31 px frame, a 14 px jump, feet 1 px above its bottom.
    expect(sprite().style.height).toBe("31px");
    expect(strip.style.height).toBe("45px");
    expect(strip.style.marginBottom).toBe("-9px");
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

  it("is not there while the composer's runner is off in Settings, and comes back with it", () => {
    saveComposerRunner(false);
    show();
    expect(host.innerHTML).toBe("");
    expect(frames.size).toBe(0);
    act(() => saveComposerRunner(true));
    expect(host.querySelector("[data-bar-pet]")).not.toBeNull();
  });

  it("follows the setting changed in another window, through storage", () => {
    show();
    localStorage.setItem("watchman.composerRunner", "0");
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: "watchman.composerRunner" })));
    expect(host.innerHTML).toBe("");
  });
});
