// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GridArcade } from "../arcade/gridArcade";

const host = vi.hoisted(() => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: host.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/window", () => ({ Window: { getByLabel: vi.fn(async () => null) } }));

function fakeArcade(id: string): GridArcade {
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
    lives: () => 0,
    gameOver: () => false,
    step: () => {},
    speechBubble: () => null,
    logoPickup: () => null,
    sprites: () => [],
    fade: () => 1,
    stamp: () => {},
    snapshot: () => (controlled ? { id } : null),
    restore: () => true,
  };
}

vi.mock("../arcade/gridGames", async (importOriginal) => {
  const real = await importOriginal<typeof import("../arcade/gridGames")>();
  const game = (id: string) => ({
    id,
    label: `${id} game`,
    playLabel: `playing ${id}`,
    touchLabel: id,
    idleDim: 1,
    lives: false,
    create: () => fakeArcade(id),
  });
  return { ...real, GRID_GAMES: [game("steerer"), game("pointer")] };
});

const { TerminalGridBackground } = await import("./TerminalGridBackground");
const { playingGameIn } = await import("../arcade/arcadePlaying");

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  const noop = new Proxy({}, { get: () => () => ({}) });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(noop as never);
  host.invoke.mockReset();
  host.invoke.mockImplementation(async () => undefined);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function render(props: Parameters<typeof TerminalGridBackground>[0] = {}) {
  act(() => root.render(createElement(TerminalGridBackground, props)));
}

const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const bar = () => container.querySelector("[data-game-bar]");

function play(slide: string) {
  act(() => button(`${slide} game`)!.click());
  const start = container.querySelector<HTMLButtonElement>('button[aria-label^="Take a rest"]')!;
  act(() => start.click());
}

describe("detaching a game into its own window", () => {
  it("saves the game, lets go of it here, and opens the window on it", () => {
    render();
    play("pointer");
    expect(bar()).not.toBeNull();

    act(() => button("Play in its own window")!.click());

    expect(host.invoke).toHaveBeenCalledWith("open_game_window", { game: "pointer" });
    expect(localStorage.getItem("watchman.arcadeSave.pointer")).not.toBeNull();
    expect(bar()).toBeNull();
  });

  it("names the game for the session's tab while it is played, and stops when play stops", () => {
    render({ sessionId: "s1" });
    expect(playingGameIn(["s1"])).toBeNull();
    play("steerer");
    expect(playingGameIn(["s1"])).toEqual({ id: "steerer", label: "steerer game" });

    act(() => button("Back to work")!.click());
    expect(playingGameIn(["s1"])).toBeNull();

    play("steerer");
    act(() => root.render(createElement("div")));
    expect(playingGameIn(["s1"])).toBeNull();
  });
});

describe("the board in the game window", () => {
  it("fills the window and plays the game it was opened on from the start", () => {
    render({ detached: { initialGame: "pointer" } });
    const board = container.firstElementChild as HTMLElement;
    expect(board.getAttribute("aria-label")).toBe("playing pointer");
    expect(bar()).not.toBeNull();
    // Already in its own window: nothing to detach.
    expect(button("Play in its own window")).toBeNull();
  });

  it("stays filling the window when play stops, ready to start again", () => {
    const shown: string[] = [];
    render({ detached: { initialGame: "steerer" }, onGameShown: (game) => shown.push(game.id) });
    act(() => button("Stop playing")!.click());

    const board = container.firstElementChild as HTMLElement;
    expect(bar()).toBeNull();
    expect(board.className).toContain("inset-0");
    expect(board.className).not.toContain("h-48");
    expect(container.querySelector('button[aria-label^="Take a rest"]')).not.toBeNull();
    expect(shown.at(-1)).toBe("steerer");
  });
});
