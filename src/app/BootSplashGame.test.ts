// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GridArcade } from "../features/terminal/arcade/gridArcade";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

/** Each board's arcade, with how often it was stepped and whether anything took control of it. */
const boards = vi.hoisted(() => [] as { id: string; steps: number; controlled: boolean }[]);

function fakeArcade(id: string): GridArcade {
  const board = { id, steps: 0, controlled: false };
  boards.push(board);
  return {
    resize: () => {},
    takeControl: () => {
      board.controlled = true;
    },
    releaseControl: () => {
      board.controlled = false;
    },
    steer: () => {},
    setMode: () => {},
    mode: () => "mid",
    controlled: () => board.controlled,
    score: () => 0,
    lives: () => 0,
    gameOver: () => false,
    step: () => {
      board.steps += 1;
    },
    speechBubble: () => null,
    logoPickup: () => null,
    sprites: () => [],
    fade: () => 1,
    stamp: () => {},
    // A game in play would hand back a save; idle has none to give.
    snapshot: () => (board.controlled ? { id } : null),
    restore: () => true,
  };
}

vi.mock("../features/terminal/arcade/gridGames", async (importOriginal) => {
  const real = await importOriginal<typeof import("../features/terminal/arcade/gridGames")>();
  const game = (id: string) => ({
    id,
    label: id,
    playLabel: `playing ${id}`,
    touchLabel: id,
    idleDim: 1,
    lives: false,
    create: () => fakeArcade(id),
  });
  return { ...real, GRID_GAMES: [game("first"), game("second")] };
});

const { BootSplashGame } = await import("./BootSplashGame");

let host: HTMLDivElement;
let root: Root;
let frame: FrameRequestCallback | null = null;

function reduceMotion(on: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: on && query.includes("prefers-reduced-motion"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

/** Runs the game's frame loop `count` times, far enough apart that each one steps. */
function runFrames(count: number) {
  for (let i = 1; i <= count; i++) {
    const next = frame;
    frame = null;
    act(() => next?.(i * 100));
  }
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frame = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    frame = null;
  });
  const noop = new Proxy({}, { get: () => () => ({}) });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(noop as never);
  // A real size, so the frame loop paints rather than waiting for layout.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    { width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) } as DOMRect,
  );
  reduceMotion(false);
  localStorage.clear();
  boards.length = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  frame = null;
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const render = () => act(() => root.render(createElement(BootSplashGame)));
const layer = () => host.querySelector<HTMLElement>("[data-boot-splash-game]");

describe("the startup screen's arcade backdrop", () => {
  it("fills the screen with the game, and takes no pointer, focus or keys", () => {
    render();
    const backdrop = layer();
    expect(backdrop).not.toBeNull();
    expect(backdrop!.hasAttribute("inert")).toBe(true);
    expect(backdrop!.getAttribute("aria-hidden")).toBe("true");
    expect(backdrop!.className).toContain("pointer-events-none");
    expect(backdrop!.className).toContain("inset-0");
    expect(backdrop!.querySelectorAll("canvas").length).toBeGreaterThan(0);
    // The game fills the screen, not the empty session's 12rem strip.
    const game = backdrop!.firstElementChild as HTMLElement;
    expect(game.className).toContain("inset-0");
    expect(game.className).not.toContain("h-48");
    expect(game.className).not.toContain("pointer-events-auto");
    // No "take a rest" button, no slide dots: nothing to press.
    expect(backdrop!.querySelector("button")).toBeNull();
  });

  it("paints no background of its own, so the window glass shows through", () => {
    render();
    const backdrop = layer()!;
    const game = backdrop.firstElementChild as HTMLElement;
    for (const element of [backdrop, game, game.firstElementChild as HTMLElement]) {
      expect(element.className).not.toMatch(/(^|\s)bg-/);
    }
  });

  it("plays only the board on show, never takes control, and saves nothing", () => {
    render();
    runFrames(5);
    const [shown, other] = boards;
    expect(shown!.steps).toBeGreaterThan(0);
    expect(other!.steps).toBe(0);
    window.dispatchEvent(new Event("pagehide"));
    act(() => root.unmount());
    root = createRoot(host);
    expect(boards.every((board) => !board.controlled)).toBe(true);
    expect(Object.keys(localStorage).filter((key) => key.startsWith("watchman.arcadeSave"))).toEqual([]);
    expect(localStorage.length).toBe(0);
  });

  it("stops its frame loop when it is unmounted with the screen", () => {
    render();
    runFrames(1);
    expect(frame).not.toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    expect(frame).toBeNull();
  });

  it("shows no game with reduced motion", () => {
    reduceMotion(true);
    render();
    expect(layer()).toBeNull();
    expect(host.querySelector("canvas")).toBeNull();
    expect(frame).toBeNull();
  });
});

describe("the startup screen (index.html)", () => {
  const page = new DOMParser().parseFromString(
    readFileSync(resolve(process.cwd(), "index.html"), "utf8"),
    "text/html",
  );
  const css = [...page.querySelectorAll("head style")].map((style) => style.textContent).join("\n");

  /**
   * happy-dom can't resolve the page's `hsl(var(…) var(…) var(…))` token, so
   * the token is pinned to a colour it can: what is under test is which rule
   * paints the screen, not the theme's arithmetic.
   */
  const THEME_BACKGROUND = "rgb(23, 23, 23)";

  let style: HTMLStyleElement;
  let splash: HTMLElement;

  beforeEach(() => {
    style = document.createElement("style");
    style.textContent = `${css}\n:root { --color-background-base: ${THEME_BACKGROUND}; }`;
    document.head.append(style);
    splash = document.importNode(page.getElementById("boot-splash")!, true);
    document.body.append(splash);
    document.documentElement.className = "";
  });

  afterEach(() => {
    style.remove();
    splash.remove();
    document.documentElement.className = "";
  });

  const opaque = () => getComputedStyle(splash).backgroundColor;
  const clear = (value: string) => value === "transparent" || /rgba\(.*,\s*0\)$/.test(value);

  it("draws the wheel large, above the game's layer", () => {
    const wheel = splash.querySelector("img")!;
    expect(wheel.getAttribute("src")).toBe("/watchman.png");
    expect(getComputedStyle(wheel).width).toBe("112px");
    expect(getComputedStyle(wheel).height).toBe("112px");
    expect(getComputedStyle(wheel).animation).toContain("boot-splash-spin");
    const gameLayer = splash.querySelector("#boot-splash-game")!;
    expect(gameLayer.compareDocumentPosition(wheel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(getComputedStyle(gameLayer).position).toBe("absolute");
  });

  it("is clear once the dark theme's glass is on", () => {
    document.documentElement.classList.add("has-native-glass");
    expect(clear(opaque())).toBe(true);
  });

  it("stays opaque in the theme's colour before the glass is on, and in the light theme", () => {
    expect(opaque()).toBe(THEME_BACKGROUND);
    document.documentElement.classList.add("has-native-glass", "theme-light");
    expect(opaque()).toBe(THEME_BACKGROUND);
  });
});
