// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GridArcade } from "../arcade/gridArcade";

function fakeArcade(): GridArcade {
  let controlled = false;
  return {
    resize: () => {},
    takeControl: () => {
      controlled = true;
    },
    releaseControl: () => {
      controlled = false;
    },
    steer: () => {},
    setMode: () => {},
    mode: () => "mid",
    controlled: () => controlled,
    score: () => 0,
    lives: () => 3,
    gameOver: () => false,
    step: () => {},
    speechBubble: () => null,
    logoPickup: () => null,
    sprites: () => [],
    fade: () => 1,
    stamp: () => {},
    snapshot: () => null,
    restore: () => true,
  };
}

vi.mock("../arcade/gridGames", async (importOriginal) => {
  const real = await importOriginal<typeof import("../arcade/gridGames")>();
  return {
    ...real,
    GRID_GAMES: [
      { id: "dodger", label: "dodger", playLabel: "dodger", touchLabel: "dodger", idleDim: 1, lives: true, create: fakeArcade },
    ],
  };
});

const { TerminalGridBackground } = await import("./TerminalGridBackground");

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  const noop = new Proxy({}, { get: () => () => ({}) });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(noop as never);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(createElement(TerminalGridBackground)));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const playButton = () => host.querySelector<HTMLButtonElement>('button[aria-label^="Take a rest"]')!;

describe("the break strip's play button", () => {
  // The owner, 2026-10-28: no pet and no text; and not a round button but a
  // see-through ghost whose skirt flaps between two frames.
  it("is a see-through ghost with no pet and no text, named for screen readers and its tooltip", () => {
    expect(playButton().getAttribute("aria-label")).toBe("Take a rest: play dodger");
    expect(playButton().getAttribute("title")).toBe("Play dodger");
    expect(playButton().querySelector("[data-kai-animation]")).toBeNull();
    expect(playButton().textContent?.trim()).toBe("");
    const ghost = playButton().querySelector("[data-play-ghost]");
    expect(ghost).not.toBeNull();
    expect(playButton().className).not.toMatch(/rounded-full|bg-white|border/);
    // Glass, not a hard colour: a faint tint over a blur cut to the ghost's shape.
    // The tint's colour and strength per theme: playGhostLight.test.ts.
    expect(ghost!.querySelector("g.play-ghost-tint")).not.toBeNull();
    const frost = ghost!.querySelector<HTMLElement>("[data-play-ghost-frost]")!;
    expect(frost.className).toContain("backdrop-blur");
    expect(frost.style.clipPath).toMatch(/^path\("M/);
    const [a, b] = [...ghost!.querySelectorAll("[data-skirt]")].map((frame) => frame.getAttribute("d"));
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(a).not.toBe(b);
  });

  it("starts the game when pressed", () => {
    act(() => playButton().click());
    expect(host.querySelector("[data-game-bar]")?.textContent).toContain("score 0");
  });

  // The owner, 2026-10-28: a magnet — it follows the cursor or jumps to the
  // finger, so a click or tap anywhere on the band plays.
  it("follows the pointer over the band and sits in the middle when there is none", () => {
    const area = host.querySelector<HTMLElement>("[data-play-area]")!;
    expect(playButton().style.left).toBe("50%");
    vi.spyOn(area, "getBoundingClientRect").mockReturnValue({ left: 100, top: 40, width: 600, height: 192 } as DOMRect);
    act(() => area.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 250, clientY: 90 })));
    expect(playButton().style.left).toBe("150px");
    expect(playButton().style.top).toBe("50px");
    act(() => area.dispatchEvent(new MouseEvent("pointerout", { bubbles: true, relatedTarget: document.body })));
    expect(playButton().style.left).toBe("50%");
  });

  it("plays from a click anywhere on the band, not only on the button", () => {
    act(() => host.querySelector<HTMLElement>("[data-play-area]")!.click());
    expect(host.querySelector("[data-game-bar]")?.textContent).toContain("score 0");
  });
});
