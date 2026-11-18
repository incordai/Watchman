// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DotGridBackdrop } from "./DotGridBackdrop";
import { DOT_REACH, DOT_REGION_TILES, DOT_PITCH, dotGridLayout, dotMask, dotRegionAt } from "../model/dotGrid";
import { loadBackgroundDots, saveBackgroundDots } from "../../features/settings/model/appearance";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
/** Animation frames, run by hand. */
let frames: FrameRequestCallback[];
let now: number;

/** Enough of a 2D context for the drawing: every call is a no-op. */
const context = new Proxy({}, { get: () => () => {}, set: () => true }) as unknown as CanvasRenderingContext2D;

beforeEach(() => {
  localStorage.clear();
  // Most of these are about the dots, which are drawn only once chosen.
  saveBackgroundDots("moving");
  frames = [];
  now = 0;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  vi.spyOn(performance, "now").mockImplementation(() => now);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const render = () => act(() => root.render(createElement(DotGridBackdrop)));
const backdrop = () => host.querySelector<HTMLElement>(".dot-grid-backdrop")!;
const canvases = () => [...host.querySelectorAll("canvas")];
const runFrames = (count: number) => {
  for (let n = 0; n < count && frames.length > 0; n++) {
    now += 16;
    const pending = frames;
    frames = [];
    act(() => pending.forEach((cb) => cb(now)));
  }
};
const px = (value: string) => Number.parseFloat(value);

it("stops the dots at the usage footer's top edge, leaving the footer's glass bare", () => {
  const footer = document.createElement("footer");
  footer.setAttribute("data-usage-footer", "");
  document.body.appendChild(footer);
  vi.spyOn(footer, "getBoundingClientRect").mockReturnValue({ top: window.innerHeight - 28 } as DOMRect);
  render();
  expect(backdrop().style.bottom).toBe("28px");
  footer.remove();
  // No footer (a phone): the dots run to the window's bottom edge.
  act(() => window.dispatchEvent(new Event("resize")));
  expect(backdrop().style.bottom).toBe("");
});

it("answers only the background: over a control or the footer the dots stay at rest", () => {
  render();
  for (const el of [document.createElement("button"), Object.assign(document.createElement("footer"), {})]) {
    if (el.tagName === "FOOTER") el.setAttribute("data-usage-footer", "");
    document.body.appendChild(el);
    act(() => el.dispatchEvent(new PointerEvent("pointermove", { clientX: 400, clientY: 300, bubbles: true })));
    runFrames(5);
    expect(backdrop().hasAttribute("data-hole")).toBe(false);
    expect(canvases().every((c) => c.hidden)).toBe(true);
    el.remove();
  }
  // The background itself still lights them.
  act(() => window.dispatchEvent(new PointerEvent("pointermove", { clientX: 400, clientY: 300 })));
  runFrames(2);
  expect(backdrop().hasAttribute("data-hole")).toBe(true);
});

it("draws the resting dots as a CSS mask on a div, never on a window-sized canvas", () => {
  render();
  const div = backdrop();
  expect(div.tagName).toBe("DIV");
  expect(div.style.getPropertyValue("--dot-grid-tile")).toBe(dotMask(dotGridLayout(1, 1)).image);
  expect(div.style.getPropertyValue("--dot-grid-pitch")).toBe(`${DOT_PITCH}px`);
  // Where the tile starts lines up with the grid's dots at this window's size.
  const mask = dotMask(dotGridLayout(window.innerWidth, window.innerHeight));
  expect(div.style.getPropertyValue("--dot-grid-x")).toBe(`${mask.x}px`);
  expect(div.style.getPropertyValue("--dot-grid-y")).toBe(`${mask.y}px`);

  // The only canvas is the small one for the dots near the pointer, sized to its block of tiles.
  const reachArea = 2 * DOT_REACH + 100;
  expect(canvases().length).toBeLessThanOrEqual(1);
  for (const canvas of canvases()) {
    expect(canvas.classList.contains("dot-grid-backdrop")).toBe(false);
    expect(px(canvas.style.width)).toBeLessThanOrEqual(reachArea);
    expect(px(canvas.style.height)).toBeLessThanOrEqual(reachArea);
    expect(canvas.width).toBeLessThanOrEqual(reachArea * 2);
    expect(canvas.height).toBeLessThanOrEqual(reachArea * 2);
    expect(Math.max(px(canvas.style.width), canvas.width)).toBeLessThan(window.innerWidth);
    expect(canvas.hidden).toBe(true);
  }
});

it("opens a hole in the mask exactly where the pointer's canvas lies, and closes it once the dots settle", () => {
  render();
  const div = backdrop();
  const canvas = canvases()[0]!;
  expect(div.hasAttribute("data-hole")).toBe(false);

  const pointer = { x: 400, y: 300 };
  act(() => window.dispatchEvent(new PointerEvent("pointermove", { clientX: pointer.x, clientY: pointer.y })));
  runFrames(5);
  const region = dotRegionAt(dotGridLayout(window.innerWidth, window.innerHeight), pointer);
  expect(div.hasAttribute("data-hole")).toBe(true);
  expect(canvas.hidden).toBe(false);
  expect(div.style.getPropertyValue("--dot-hole-x")).toBe(`${region.x}px`);
  expect(div.style.getPropertyValue("--dot-hole-y")).toBe(`${region.y}px`);
  expect(div.style.getPropertyValue("--dot-hole-size")).toBe(`${DOT_REGION_TILES * DOT_PITCH}px`);
  expect(canvas.style.transform).toBe(`translate(${region.x}px, ${region.y}px)`);
  expect(px(canvas.style.width)).toBe(DOT_REGION_TILES * DOT_PITCH);

  // The pointer leaves the window: the dots settle, the hole closes, the canvas hides, and the frames stop.
  act(() => window.dispatchEvent(new PointerEvent("pointerout", { relatedTarget: null })));
  runFrames(600);
  expect(frames.length).toBe(0);
  expect(div.hasAttribute("data-hole")).toBe(false);
  expect(canvas.hidden).toBe(true);
});

it("shows only the CSS dots under reduced motion: no canvas and no pointer listening", () => {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) => ({ matches: query.includes("reduce"), media: query }) as MediaQueryList,
  );
  const listen = vi.spyOn(window, "addEventListener");
  render();
  expect(backdrop().style.getPropertyValue("--dot-grid-tile")).not.toBe("");
  expect(canvases().length).toBe(0);
  expect(listen.mock.calls.some(([type]) => String(type).startsWith("pointer"))).toBe(false);
});

it("lies behind the panels: both layers below them, with no pointer events and no filter", () => {
  const css = readFileSync(resolve(process.cwd(), "src/styles/index.css"), "utf8");
  for (const selector of [".dot-grid-backdrop", ".dot-grid-pointer"]) {
    const rule = css.match(new RegExp(`\\n\\${selector} \\{([^}]*)\\}`))?.[1] ?? "";
    expect(rule).toMatch(/z-index: -\d+;/);
    expect(rule).toContain("pointer-events: none;");
    expect(rule).not.toMatch(/(^|[\s;])filter:/);
  }
});

it("keeps the Background dots setting, Off (the bare glass) when nothing was chosen", () => {
  localStorage.removeItem("watchman.backgroundDots");
  expect(loadBackgroundDots()).toBe("off");
  // A new install, or one that never chose: no dots drawn at all.
  render();
  expect(host.querySelector(".dot-grid-backdrop")).toBeNull();
  saveBackgroundDots("still");
  expect(loadBackgroundDots()).toBe("still");
  localStorage.setItem("watchman.backgroundDots", "sparkly");
  expect(loadBackgroundDots()).toBe("off");
});

it("keeps dots someone chose before the default changed", () => {
  // Saved by an older version, when Moving was the default and was picked.
  localStorage.setItem("watchman.backgroundDots", "moving");
  expect(loadBackgroundDots()).toBe("moving");
  render();
  expect(canvases().length).toBe(1);
});

it("renders nothing when the dots are Off", () => {
  saveBackgroundDots("off");
  render();
  expect(host.querySelector(".dot-grid-backdrop")).toBeNull();
  expect(canvases().length).toBe(0);
});

it("shows the CSS dots alone when Still: no canvas, and the pointer moves nothing", () => {
  saveBackgroundDots("still");
  const listen = vi.spyOn(window, "addEventListener");
  render();
  expect(backdrop().style.getPropertyValue("--dot-grid-tile")).not.toBe("");
  expect(canvases().length).toBe(0);
  expect(listen.mock.calls.some(([type]) => String(type).startsWith("pointer"))).toBe(false);
  act(() => window.dispatchEvent(new PointerEvent("pointermove", { clientX: 400, clientY: 300 })));
  expect(frames.length).toBe(0);
  expect(backdrop().hasAttribute("data-hole")).toBe(false);
});

it("applies a change of the setting at once: Moving, Still, Off and back to Moving", () => {
  render();
  expect(canvases().length).toBe(1);
  act(() => window.dispatchEvent(new PointerEvent("pointermove", { clientX: 400, clientY: 300 })));
  runFrames(3);
  expect(backdrop().hasAttribute("data-hole")).toBe(true);

  act(() => saveBackgroundDots("still"));
  expect(canvases().length).toBe(0);
  expect(backdrop().hasAttribute("data-hole")).toBe(false);

  act(() => saveBackgroundDots("off"));
  expect(host.querySelector(".dot-grid-backdrop")).toBeNull();

  act(() => saveBackgroundDots("moving"));
  expect(canvases().length).toBe(1);
  frames = [];
  act(() => window.dispatchEvent(new PointerEvent("pointermove", { clientX: 200, clientY: 200 })));
  runFrames(3);
  expect(backdrop().hasAttribute("data-hole")).toBe(true);
  expect(canvases()[0]!.hidden).toBe(false);
});
