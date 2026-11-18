// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
import { PromptOutline } from "./PromptOutline";

let container: HTMLDivElement;
let root: Root;
let scroller: HTMLDivElement;
let observed: Element[];

const blocks: Block[] = [
  { id: "u1", role: "user", text: "First" },
  { id: "a1", role: "assistant", text: "One" },
  { id: "u2", role: "user", text: "Second" },
];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  observed = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(target: Element) {
        observed.push(target);
      }
      disconnect() {}
    },
  );
  container = document.createElement("div");
  scroller = document.createElement("div");
  scroller.className = "agent-transcript";
  scroller.append(document.createElement("div"));
  container.append(scroller);
  document.body.append(container);
  root = createRoot(container.appendChild(document.createElement("div")));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function render(visible: boolean) {
  act(() =>
    root.render(
      createElement(PromptOutline, {
        blocks,
        scope: { current: container },
        scroller,
        visible,
      }),
    ),
  );
}

it("does not watch a hidden tab's transcript", () => {
  const listen = vi.spyOn(scroller, "addEventListener");
  render(false);
  expect(observed).toEqual([]);
  expect(listen).not.toHaveBeenCalledWith(
    "scroll",
    expect.anything(),
    expect.anything(),
  );
});

it("starts watching once the tab is shown", () => {
  render(false);
  render(true);
  expect(observed).toContain(scroller);
});

it("reads layout after the frame's own work, not inside the frame", () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const read = vi
    .spyOn(scroller, "getBoundingClientRect")
    .mockReturnValue({ top: 0, bottom: 0, height: 0 } as DOMRect);
  try {
    render(true);
    expect(frames.length).toBeGreaterThan(0);
    act(() => frames.splice(0).forEach((frame) => frame(0)));
    expect(read).not.toHaveBeenCalled();
    act(() => vi.runOnlyPendingTimers());
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("lands a jumped-to prompt below the transcript's top scroll padding", () => {
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  const turn = document.createElement("div");
  turn.className = "transcript-turn";
  const anchor = document.createElement("div");
  anchor.dataset.promptAnchor = "u1";
  turn.append(anchor);
  scroller.firstElementChild!.append(turn);
  turn.getBoundingClientRect = () => ({ top: 300 }) as DOMRect;
  scroller.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
  let top = 0;
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = value;
    },
  });
  scroller.style.scrollPaddingTop = "20px";
  render(true);
  const first = container.querySelector<HTMLButtonElement>(
    '[aria-label="Prompts"] button',
  )!;
  act(() => first.click());
  expect(top).toBe(280);
});

it("drops a pending measurement when the tab is hidden", () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const read = vi
    .spyOn(scroller, "getBoundingClientRect")
    .mockReturnValue({ top: 0, bottom: 0, height: 0 } as DOMRect);
  try {
    render(true);
    act(() => frames.splice(0).forEach((frame) => frame(0)));
    render(false);
    act(() => vi.runOnlyPendingTimers());
    expect(read).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
