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
    expect(kai().style.backgroundImage).toContain("sprites/kai/spritesheet.webp");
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

  it("meditates, still, under reduced motion", () => {
    media(true);
    render(true);
    frames(1);
    expect(animation()).toBe("idle");
    expect(cell()).toEqual({ column: 0, row: 0 });
    frames(40);
    expect(animation()).toBe("idle");
    expect(cell()).toEqual({ column: 0, row: 0 });
  });
});
