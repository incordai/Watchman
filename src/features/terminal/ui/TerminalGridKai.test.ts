// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GridArcade } from "../arcade/gridArcade";
import { KAI_CHEER_MS, KAI_SAD_MS } from "./useKaiGameMood";

/** The one game on the strip: its score and lives are set by each test. */
const game = { score: 0, lives: 3 };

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
    score: () => game.score,
    lives: () => game.lives,
    gameOver: () => game.lives === 0,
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
      {
        id: "dodger",
        label: "dodger",
        playLabel: "dodger",
        touchLabel: "dodger",
        idleDim: 1,
        lives: true,
        create: fakeArcade,
      },
    ],
  };
});

const { TerminalGridBackground } = await import("./TerminalGridBackground");

/** Animation frames the strip and Kai asked for, run by hand. */
const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
let clock = 0;

/** One frame of the strip's loop, far enough on that it reads the game's HUD. */
function tick() {
  clock += 50;
  const due = [...frames.values()];
  frames.clear();
  act(() => {
    for (const run of due) run(clock);
  });
}

function wait(ms: number) {
  act(() => void vi.advanceTimersByTime(ms));
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  game.score = 0;
  game.lives = 3;
  clock = 0;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.set(id, run);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  // A canvas that draws nothing, on a strip with a size, so the loop runs.
  const noop = new Proxy({}, { get: () => () => ({}) });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(noop as never);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    { x: 0, y: 0, left: 0, top: 0, right: 700, bottom: 192, width: 700, height: 192 } as DOMRect,
  );
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(createElement(TerminalGridBackground)));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  frames.clear();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const restButton = () =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("take a rest"))!;
const barKai = () =>
  host.querySelector("[data-game-bar]")?.querySelector('[role="img"]')?.getAttribute("aria-label");

function play() {
  act(() => restButton().click());
}

describe("Kai beside the break games", () => {
  it("meditates on the take-a-rest button while nobody plays", () => {
    expect(restButton().querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Kai, meditating");
  });

  it("spins the Watchwheel in the game bar while you play", () => {
    play();
    expect(barKai()).toBe("Kai, spinning the Watchwheel");
    tick();
    expect(barKai()).toBe("Kai, spinning the Watchwheel");
  });

  it("jumps for joy when the score goes up, then gets back to work", () => {
    play();
    game.score = 10;
    tick();
    expect(host.querySelector("[data-game-bar]")?.textContent).toContain("score 10");
    expect(barKai()).toBe("Kai, jumping for joy");
    wait(KAI_CHEER_MS - 100);
    expect(barKai()).toBe("Kai, jumping for joy");
    wait(200);
    expect(barKai()).toBe("Kai, spinning the Watchwheel");
  });

  it("is sad for a while when a life is lost, and again at game over", () => {
    play();
    game.lives = 2;
    tick();
    expect(barKai()).toBe("Kai, sad");
    wait(KAI_SAD_MS - 100);
    expect(barKai()).toBe("Kai, sad");
    wait(200);
    expect(barKai()).toBe("Kai, spinning the Watchwheel");
    game.lives = 0;
    tick();
    expect(host.querySelector("[data-game-bar]")?.textContent).toContain("game over");
    expect(barKai()).toBe("Kai, sad");
  });

  it("does not cheer for the score a game comes back with", () => {
    game.score = 40;
    play();
    expect(host.querySelector("[data-game-bar]")?.textContent).toContain("score 40");
    tick();
    expect(barKai()).toBe("Kai, spinning the Watchwheel");
  });

  it("goes back to meditating when you go back to work", () => {
    play();
    game.score = 5;
    tick();
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Back to work"]')!.click());
    expect(host.querySelector("[data-game-bar]")).toBeNull();
    expect(restButton().querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Kai, meditating");
  });
});
