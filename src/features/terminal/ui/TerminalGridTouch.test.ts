// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GridArcade } from "../arcade/gridArcade";

/** What the strip asked each game to do, by game id. */
const calls: Record<string, string[]> = {};

function fakeArcade(id: string, pointer: boolean): GridArcade {
  const log = (entry: string) => (calls[id] ??= []).push(entry);
  let controlled = false;
  return {
    resize: () => {},
    takeControl: () => {
      controlled = true;
    },
    releaseControl: () => {
      controlled = false;
    },
    steer: (x, y) => log(`steer ${x},${y}`),
    press: () => log("press"),
    ...(pointer ? { pointAt: (col: number, row: number) => log(`point ${col},${row}`) } : {}),
    setMode: () => {},
    mode: () => "mid",
    controlled: () => controlled,
    score: () => 0,
    lives: () => 0,
    gameOver: () => false,
    step: () => {},
    speechBubble: () => null,
    logoPickup: () => null,
    sprites: () => [],
    fade: () => 1,
    stamp: () => {},
    // Saves come back whole, so a save is still there after taking control.
    snapshot: () => (controlled ? { id } : null),
    restore: () => true,
  };
}

vi.mock("../arcade/gridGames", async (importOriginal) => {
  const real = await importOriginal<typeof import("../arcade/gridGames")>();
  const game = (id: string, pointer: boolean) => ({
    id,
    label: id,
    playLabel: id,
    touchLabel: id,
    idleDim: 1,
    lives: false,
    create: () => fakeArcade(id, pointer),
  });
  return { ...real, GRID_GAMES: [game("steerer", false), game("pointer", true)] };
});

const { TerminalGridBackground } = await import("./TerminalGridBackground");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  for (const key of Object.keys(calls)) delete calls[key];
  // A canvas that draws nothing: the strip only needs a context to boot its boards.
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
  vi.restoreAllMocks();
});

const strip = () => host.firstElementChild as HTMLElement;
const button = (text: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text))!;
const dot = (slide: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${slide}"]`)!;

function pointer(type: string, x: number, y: number, pointerType = "touch") {
  act(() => {
    strip().dispatchEvent(
      new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType, clientX: x, clientY: y, button: 0 }),
    );
  });
}

function play(slide: string) {
  act(() => dot(slide).click());
  act(() => button("take a rest").click());
}

describe("playing the break games by touch", () => {
  it("steers with a swipe, turns again within one drag, and acts on a tap", () => {
    play("steerer");
    pointer("pointerdown", 100, 100);
    pointer("pointermove", 110, 102); // under a swipe: nothing yet
    pointer("pointermove", 140, 104); // a swipe right
    pointer("pointermove", 142, 70); // then up, same finger
    pointer("pointerup", 142, 70);
    pointer("pointerdown", 50, 50);
    pointer("pointerup", 52, 51); // a tap
    expect(calls.steerer).toEqual(["steer 1,0", "steer 0,-1", "press"]);
  });

  it("takes a tap in chess-like games as the square under the finger", () => {
    play("pointer");
    pointer("pointerdown", 71, 36);
    pointer("pointerup", 71, 36);
    expect(calls.pointer).toEqual(["point 10,5"]);
  });

  it("leaves a mouse to click, not swipe", () => {
    play("steerer");
    pointer("pointerdown", 100, 100, "mouse");
    pointer("pointermove", 160, 100, "mouse");
    pointer("pointerup", 160, 100, "mouse");
    expect(calls.steerer).toBeUndefined();
  });

  it("does not let a finger scroll the page out from under a canvas game", () => {
    play("steerer");
    expect(strip().className).toContain("touch-none");
  });
});

describe("the game bar", () => {
  const saved = (id: string) => localStorage.getItem(`watchman.arcadeSave.${id}`);
  const keep = (id: string) =>
    localStorage.setItem(
      `watchman.arcadeSave.${id}`,
      JSON.stringify({ version: 1, state: { id }, score: 40, lives: 0, mode: "mid", savedAt: 1 }),
    );

  afterEach(() => localStorage.clear());

  it("restarts only the game being played: its save goes, the other games keep theirs", () => {
    keep("steerer");
    keep("pointer");
    play("steerer");
    expect(saved("steerer")).not.toBeNull();
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Restart this game"]')!.click());
    expect(saved("steerer")).toBeNull();
    expect(saved("pointer")).not.toBeNull();
  });

  it("shows restart and back as icons on a phone, and as words on a wider screen", () => {
    play("steerer");
    for (const name of ["Restart this game", "Back to work"]) {
      const action = host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
      expect(action.querySelector("svg")?.getAttribute("class")).toContain("sm:hidden");
      expect(action.querySelector("span.max-sm\\:hidden")?.textContent).toMatch(/restart|back to work/);
    }
  });
});
