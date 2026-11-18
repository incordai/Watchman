// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectRail } from "./ProjectRail";
import { RAIL_FLIP_DURATION_MS, RAIL_FLIP_EASING } from "./useRailFlip";
import { savePinnedProjects } from "../../features/projects/model/recents";

vi.mock("./SidebarUpdate", () => ({ SidebarUpdateFooter: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let reducedMotion = false;
const animations: Array<{
  element: HTMLElement;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
}> = [];

/** Rows and labels laid out top to bottom, 33 px apart, in document order. */
const rows = () => [...document.querySelectorAll<HTMLElement>("[data-project-path], [data-rail-label]")];

beforeEach(() => {
  localStorage.clear();
  reducedMotion = false;
  animations.length = 0;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("reduce") ? reducedMotion : false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const index = rows().indexOf(this);
    // Everything else, the list included, is one tall box at the top: no row is out of view.
    const top = index < 0 ? 0 : index * 33;
    const height = index < 0 ? 1000 : 32;
    return { top, left: 0, width: 200, height, bottom: top + height, right: 200, x: 0, y: top, toJSON() {} } as DOMRect;
  });
  vi.spyOn(HTMLElement.prototype, "animate").mockImplementation(function (
    this: HTMLElement,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions,
  ) {
    animations.push({
      element: this,
      keyframes: keyframes as Keyframe[],
      options: options as KeyframeAnimationOptions,
    });
    return { cancel() {}, finish() {}, onfinish: null, oncancel: null } as unknown as Animation;
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const project = (n: number) => ({ path: `/work/p${n}`, openedAt: n });

function render(patch: Partial<ComponentProps<typeof ProjectRail>> = {}) {
  const props: ComponentProps<typeof ProjectRail> = {
    cwd: "",
    recents: [1, 2, 3, 4].map(project),
    onSelectProject: () => {},
    onOpenProject: () => {},
    onOpenSettings: () => {},
    phone: false,
    ...patch,
  };
  act(() => root.render(createElement(ProjectRail, props)));
}

const card = (path: string) => host.querySelector<HTMLElement>(`[data-project-path="${path}"]`)!;
const tops = () => new Map(rows().map((row) => [row.getAttribute("data-project-path") ?? row.textContent, row.getBoundingClientRect().top]));
const slides = (element: HTMLElement) =>
  animations.filter((call) => call.element === element && "transform" in call.keyframes[0] && call.keyframes.length === 2);

function pinFourth() {
  act(() => savePinnedProjects(["/work/p4"]));
  animations.length = 0;
}

it("glides an unpinned project from its place in Pinned to its place in the list, and the rows it passes with it", () => {
  render();
  pinFourth();
  const before = tops();
  expect(host.querySelector('[data-rail-label="Pinned"]')).not.toBeNull();

  act(() => card("/work/p4").querySelector<HTMLButtonElement>('button[aria-label="Unpin project"]')!.click());
  const after = tops();
  expect(host.querySelector('[data-rail-label="Pinned"]')).toBeNull();

  // The unpinned card: one slide, from where it was drawn to its new place.
  const moved = card("/work/p4");
  const offset = before.get("/work/p4")! - after.get("/work/p4")!;
  expect(offset).not.toBe(0);
  const [slide, ...extra] = slides(moved);
  expect(extra).toEqual([]);
  expect(slide.keyframes).toEqual([
    { transform: `translate3d(0px, ${offset}px, 0)` },
    { transform: "translate3d(0, 0, 0)" },
  ]);
  expect(slide.options).toMatchObject({ duration: RAIL_FLIP_DURATION_MS, easing: RAIL_FLIP_EASING });

  // Every other card that shifted slides too, by its own distance.
  let shifted = 0;
  for (const path of ["/work/p1", "/work/p2", "/work/p3"]) {
    const distance = before.get(path)! - after.get(path)!;
    const calls = slides(card(path));
    if (distance === 0) {
      expect(calls).toEqual([]);
      continue;
    }
    shifted++;
    expect(calls).toHaveLength(1);
    expect(calls[0].keyframes[0]).toEqual({ transform: `translate3d(0px, ${distance}px, 0)` });
  }
  expect(shifted).toBeGreaterThan(0);

  // The Pinned label does not vanish: a copy of it fades out where it stood, then goes.
  const fade = animations.find((call) => call.element.textContent === "Pinned" && !call.element.hasAttribute("data-rail-label"));
  expect(fade?.keyframes).toEqual([{ opacity: 1 }, { opacity: 0 }]);
  expect(fade?.element.getAttribute("aria-hidden")).toBe("true");
});

it("glides a pinned project up into Pinned and fades the new labels in", () => {
  render();
  const before = tops();
  act(() => card("/work/p4").querySelector<HTMLButtonElement>('button[aria-label="Pin project"]')!.click());
  const after = tops();
  const offset = before.get("/work/p4")! - after.get("/work/p4")!;
  expect(offset).not.toBe(0);
  expect(slides(card("/work/p4"))[0]?.keyframes[0]).toEqual({ transform: `translate3d(0px, ${offset}px, 0)` });
  for (const label of ["Pinned", "Others"]) {
    const element = host.querySelector<HTMLElement>(`[data-rail-label="${label}"]`)!;
    const appear = animations.find((call) => call.element === element);
    expect(appear?.keyframes[0]).toMatchObject({ opacity: 0 });
  }
});

it("moves nothing under reduced motion", () => {
  reducedMotion = true;
  render();
  pinFourth();
  act(() => card("/work/p4").querySelector<HTMLButtonElement>('button[aria-label="Unpin project"]')!.click());
  expect(host.querySelector('[data-rail-label="Pinned"]')).toBeNull();
  expect(animations).toEqual([]);
});

it("leaves changes that keep every project in its section alone", () => {
  render();
  pinFourth();
  // A save that changes nothing about where projects sit: no glide.
  act(() => savePinnedProjects(["/work/p4"]));
  expect(animations).toEqual([]);
});
