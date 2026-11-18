// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KAI_ATLAS } from "../../terminal/arcade/spritePet";
import { RUNNER_SIZE, RUNNER_WIDTH } from "../model/composerRunner";
import { ComposerRunner } from "./ComposerRunner";

/** Kai in the composer's runner: the animation for each thing the runner does. */

let frame: FrameRequestCallback | null = null;
let now = 1000;
let host: HTMLDivElement;
let root: Root;
let pane: HTMLDivElement;
let box: HTMLDivElement;
let textbox: HTMLTextAreaElement;

function media(reduce: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduce && query.includes("prefers-reduced-motion"),
  }));
}

function rect(left: number, top: number, width: number, height: number) {
  return { left, top, right: left + width, bottom: top + height, width, height } as DOMRect;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // The bugs and coins come at random (`runnerGame.ts` spawn, `composerRunner.ts`
  // nextCoinDelay, pickCoinX), and a hop for a coin can land on any frame a
  // test checks: fixed for every test here, so each run draws the same frames.
  // Left random, two of these tests failed now and then (4 runs in 15).
  vi.spyOn(Math, "random").mockReturnValue(0.3);
  media(false);
  now = 1000;
  vi.spyOn(performance, "now").mockReturnValue(now);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frame = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  pane = document.createElement("div");
  pane.dataset.sessionDrop = "";
  box = document.createElement("div");
  box.dataset.composer = "";
  textbox = document.createElement("textarea");
  box.append(textbox);
  pane.append(box);
  vi.spyOn(box, "getBoundingClientRect").mockReturnValue(rect(20, 400, 600, 80));
  document.body.append(pane);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  pane.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function render(busy: boolean) {
  act(() => root.render(createElement(ComposerRunner, { boxRef: { current: box }, busy, onExited: vi.fn() })));
}

function frames(count: number) {
  for (let i = 0; i < count; i++) {
    now += 16;
    act(() => frame?.(now));
  }
}

function space() {
  act(() => void textbox.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true })));
}

const layer = () => document.body.lastElementChild as HTMLElement;
const kai = () => layer().querySelector<HTMLElement>("[data-kai-animation]")!;
const animation = () => kai().dataset.kaiAnimation;
/** The sheet cell Kai shows, read back from his background position. */
function cell() {
  const [x, y] = kai().style.backgroundPosition.split(" ").map((part) => Number.parseFloat(part));
  return {
    column: Math.round(((x ?? 0) / 100) * (KAI_ATLAS.columns - 1)),
    row: Math.round(((y ?? 0) / 100) * (KAI_ATLAS.rows - 1)),
  };
}

describe("Kai in the composer's runner", () => {
  it("is drawn from his sprite sheet at a readable size, not as a project mascot", () => {
    render(true);
    frames(1);
    expect(kai().style.backgroundImage).toContain("sprites/ravi/spritesheet.webp");
    const sprite = kai().parentElement!;
    expect(sprite.style.width).toBe(`${RUNNER_WIDTH}px`);
    expect(sprite.style.height).toBe(`${RUNNER_SIZE}px`);
    expect(layer().querySelector("svg.mascot-active")).toBeNull();
  });

  it("runs right along the ledge, frame after frame, and runs left on the way back", () => {
    render(true);
    frames(1);
    expect(animation()).toBe("runRight");
    expect(cell().row).toBe(1);
    const seen = new Set<number>();
    for (let i = 0; i < 12; i++) {
      frames(1);
      seen.add(cell().column);
    }
    expect(seen.size).toBeGreaterThan(1);
    // 580 px of ledge at 160 px/s: back the other way within four seconds.
    frames(250);
    expect(animation()).toBe("runLeft");
    expect(cell().row).toBe(2);
  });

  it("in the jump game: runs on the ground, jumps in the air, and is sad after a crash", () => {
    render(true);
    textbox.focus();
    frames(1);
    space();
    frames(2);
    expect(layer().dataset.playing).toBe("true");
    expect(animation()).toBe("runRight");

    space();
    frames(6);
    expect(animation()).toBe("jump");
    frames(60);
    expect(animation()).toBe("runRight");

    // No more jumps: the first bug reaches him.
    for (let i = 0; i < 600 && animation() !== "failed"; i++) frames(1);
    expect(animation()).toBe("failed");
    expect(kai().parentElement!.classList.contains("mascot-stunned")).toBe(true);
  });

  it("jumps away when the turn ends", () => {
    render(true);
    frames(3);
    render(false);
    frames(2);
    expect(animation()).toBe("jump");
  });

  it("is sad when he bonks the jump-to-latest chevron", () => {
    const chevron = document.createElement("button");
    chevron.dataset.jumpToBottom = "";
    pane.append(chevron);
    // Right on the ledge, just ahead of where he starts.
    vi.spyOn(chevron, "getBoundingClientRect").mockReturnValue(rect(80, 380, 24, 24));
    render(true);
    let hurt = false;
    for (let i = 0; i < 60 && !hurt; i++) {
      frames(1);
      hurt = animation() === "failed";
    }
    expect(hurt).toBe(true);
  });

  it("runs on his own under reduced motion too, and after a lost game", () => {
    // The owner's phone has reduced motion on (5f5d69b): there Kai stood
    // still, meditating, while the turn ran and after a lost game, though the
    // game itself moved (the owner, 2026-10-25: "it does not auto run on
    // idle"). The runner has its own switch in Settings for anyone who wants
    // him gone.
    media(true);
    render(true);
    textbox.focus();
    frames(1);
    const x = () => Number.parseInt(kai().parentElement!.style.getPropertyValue("--runner-x"), 10);
    const start = x();
    frames(20);
    expect(animation()).toBe("runRight");
    expect(x()).toBeGreaterThan(start + 20);

    // A lost game nobody restarts goes back to the run after 5 s.
    space();
    frames(2);
    expect(layer().dataset.playing).toBe("true");
    for (let i = 0; i < 600 && animation() !== "failed"; i++) frames(1);
    expect(animation()).toBe("failed");
    frames(Math.ceil(5200 / 16));
    expect(layer().dataset.playing).toBe("false");
    const after = x();
    frames(20);
    // Running again — a hop for a coin is part of the run — and not the
    // meditating or stunned pose a frozen Kai would show.
    expect(animation()).toMatch(/^(run(Right|Left)|jump)$/);
    expect(Math.abs(x() - after)).toBeGreaterThan(20);
  });
});
