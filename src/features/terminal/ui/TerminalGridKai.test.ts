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
  // Frames are not under test: hold them all.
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

const restButton = () =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("take a rest"))!;

describe("Kai on the break strip", () => {
  it("meditates on the take-a-rest button, hidden from screen readers since the button names itself", () => {
    const kai = restButton().querySelector<HTMLElement>("[data-kai-animation]");
    expect(kai?.dataset.kaiAnimation).toBe("idle");
    expect(kai?.getAttribute("aria-hidden")).toBe("true");
    expect(restButton().querySelector('[role="img"]')).toBeNull();
  });

  it("stays out of the game bar while a game is played", () => {
    act(() => restButton().click());
    const bar = host.querySelector<HTMLElement>("[data-game-bar]")!;
    expect(bar.textContent).toContain("score 0");
    expect(bar.querySelector("[data-kai-animation]")).toBeNull();
  });
});
