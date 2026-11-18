// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GridArcade } from "../../terminal/arcade/gridArcade";

const host = vi.hoisted(() => ({
  closeRequested: null as (() => void) | null,
  setAlwaysOnTop: vi.fn(async (_on: boolean) => undefined),
  show: null as ((event: { payload: string }) => void) | null,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_name: string, handler: (event: { payload: string }) => void) => {
    host.show = handler;
    return () => {};
  },
}));
vi.mock("@tauri-apps/api/window", () => ({
  Window: { getByLabel: async () => null },
  getCurrentWindow: () => ({
    onCloseRequested: async (handler: () => void) => {
      host.closeRequested = handler;
      return () => {};
    },
    setAlwaysOnTop: host.setAlwaysOnTop,
    minimize: async () => undefined,
    close: async () => undefined,
  }),
}));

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

vi.mock("../../terminal/arcade/gridGames", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../terminal/arcade/gridGames")>();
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

const { GameWindow } = await import("./GameWindow");

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  const noop = new Proxy({}, { get: () => () => ({}) });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(noop as never);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(GameWindow, { initialGame: "pointer" })));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const board = () => container.querySelector("main")!.firstElementChild as HTMLElement | null;

describe("the game window", () => {
  it("plays the detached game and names it, with its icon, in its own title bar", () => {
    expect(board()?.getAttribute("aria-label")).toBe("playing pointer");
    const header = container.querySelector("header")!;
    expect(header.hasAttribute("data-tauri-drag-region")).toBe(true);
    expect(header.textContent).toContain("pointer game");
    expect(header.querySelector("svg")).not.toBeNull();
  });

  it("saves the game before the window closes, however it is closed", () => {
    expect(localStorage.getItem("watchman.arcadeSave.pointer")).toBeNull();
    act(() => host.closeRequested!());
    expect(localStorage.getItem("watchman.arcadeSave.pointer")).not.toBeNull();
    expect(board()).toBeNull();
  });

  it("keeps the window on top when pinned", async () => {
    const pin = container.querySelector<HTMLButtonElement>('button[aria-label="Keep on top"]')!;
    await act(async () => pin.click());
    expect(host.setAlwaysOnTop).toHaveBeenCalledWith(true);
    expect(container.querySelector('button[aria-label="Stop keeping on top"]')?.getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("switches to another game when one is detached while it is open", () => {
    act(() => host.show!({ payload: "steerer" }));
    expect(board()?.getAttribute("aria-label")).toBe("playing steerer");
  });
});
