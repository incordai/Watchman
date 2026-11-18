// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useReplyReflowAnchor } from "./useReplyReflowAnchor";

let frames: FrameRequestCallback[];
let resize: ResizeObserverCallback;
let host: HTMLDivElement;
let scroller: HTMLDivElement;
let text: Text;
let width: number;
let glyphTop: number;
let caretDescriptor: PropertyDescriptor | undefined;
/** Where `caretRangeFromPoint` finds text; null finds only the gap between paragraphs. */
let caretAt: ((y: number) => boolean) | null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  host = document.createElement("div");
  scroller = document.createElement("div");
  scroller.innerHTML =
    '<div><div data-chat-message-role="assistant">A visible reply</div></div>';
  document.body.append(host, scroller);
  text = scroller.querySelector("[data-chat-message-role]")!.firstChild as Text;
  width = 200;
  glyphTop = 48;
  caretAt = () => true;
  vi.spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(
    () =>
      ({ top: glyphTop - scroller.scrollTop, width: 8, height: 16 }) as DOMRect,
  );
  Object.defineProperty(scroller, "clientWidth", { get: () => width });
  scroller.getBoundingClientRect = () =>
    ({ top: 0, left: 0, width, height: 200 }) as DOMRect;
  caretDescriptor = Object.getOwnPropertyDescriptor(
    document,
    "caretRangeFromPoint",
  );
  Object.defineProperty(document, "caretRangeFromPoint", {
    configurable: true,
    value: (_x: number, y: number) => {
      const range = document.createRange();
      if (caretAt?.(y)) {
        range.setStart(text, 3);
        range.setEnd(text, 4);
      } else range.selectNodeContents(scroller);
      return range;
    },
  });
});

afterEach(() => {
  host.remove();
  scroller.remove();
  if (caretDescriptor)
    Object.defineProperty(document, "caretRangeFromPoint", caretDescriptor);
  else Reflect.deleteProperty(document, "caretRangeFromPoint");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(following = { current: false }) {
  const remember = vi.fn();
  function Probe() {
    useReplyReflowAnchor(scroller, true, following, remember);
    return null;
  }
  const root = createRoot(host);
  act(() => root.render(createElement(Probe)));
  return { remember, unmount: () => act(() => root.unmount()) };
}

it("keeps the reader's character in place when a narrower pane rewraps the reply", () => {
  const { remember, unmount } = mount();
  act(() => frames.shift()!(0));
  width = 100;
  glyphTop = 148;
  act(() => resize([], {} as ResizeObserver));
  expect(scroller.scrollTop).toBe(100);
  expect(remember).toHaveBeenCalledWith(scroller);
  unmount();
});

it("keeps a visible character anchored when the first probe lands between paragraphs", () => {
  caretAt = (y) => y !== 32;
  const { remember, unmount } = mount();
  act(() => frames.shift()!(0));
  width = 100;
  glyphTop = 148;
  act(() => resize([], {} as ResizeObserver));
  expect(scroller.scrollTop).toBe(100);
  expect(remember).toHaveBeenCalledWith(scroller);
  unmount();
});

it("follows the reader's glyph through wheel momentum that outlasts the wheel event", () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const { unmount } = mount();
  act(() => frames.shift()!(0));
  width = 100;
  glyphTop = 148;
  act(() => resize([], {} as ResizeObserver));
  expect(scroller.scrollTop).toBe(100);

  // Momentum continues after the wheel event's quiet period. Each scroll
  // must update the reader's glyph until the gesture settles.
  scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 40 }));
  for (const [time, movement] of [
    [0, 20],
    [150, 30],
    [250, 40],
  ]) {
    now = time;
    scroller.scrollTop = 100 + movement;
    scroller.dispatchEvent(new Event("scroll"));
    act(() => {
      while (frames.length) frames.shift()!(now);
    });
  }
  width = 200;
  glyphTop = 248;
  act(() => resize([], {} as ResizeObserver));
  expect(scroller.scrollTop).toBe(240);

  // A native scroll can reach the main thread after the input's quiet
  // window, even when the wheel's animation frame has already run.
  now = 1000;
  scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 40 }));
  act(() => {
    while (frames.length) frames.shift()!(now);
  });
  now = 1250;
  scroller.scrollTop = 280;
  scroller.dispatchEvent(new Event("scroll"));
  act(() => {
    while (frames.length) frames.shift()!(now);
  });
  width = 100;
  glyphTop = 348;
  act(() => resize([], {} as ResizeObserver));
  expect(scroller.scrollTop).toBe(380);
  unmount();
});

it("keeps the bookmark when streamed layout moves it just after scrolling stops", () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const { unmount } = mount();
  act(() => frames.shift()!(0));
  // A wheel tick with no offset change leaves the input window open.
  scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
  act(() => {
    while (frames.length) frames.shift()!(now);
  });
  // The reply grows above the reader while the offset is stationary.
  glyphTop = 88;
  act(() => resize([], {} as ResizeObserver));
  expect(scroller.scrollTop).toBe(40);
  unmount();
});

it("ignores the restored native offset when a cached tab returns", () => {
  const remember = vi.fn();
  const following = { current: false };
  function Probe({ visible }: { visible: boolean }) {
    useReplyReflowAnchor(scroller, visible, following, remember);
    return null;
  }
  const root = createRoot(host);
  act(() => root.render(createElement(Probe, { visible: true })));
  act(() => frames.shift()!(0));
  act(() => root.render(createElement(Probe, { visible: false })));
  // Activation restores a cached offset before this hook runs again; its
  // scroll event arrives after the hook has re-attached.
  scroller.scrollTop = 60;
  act(() => root.render(createElement(Probe, { visible: true })));
  scroller.dispatchEvent(new Event("scroll"));
  act(() => {
    while (frames.length) frames.shift()!(0);
  });
  act(() => resize([], {} as ResizeObserver));
  expect(scroller.scrollTop).toBe(0);
  act(() => root.unmount());
});

it("resolves the saved character after its text merges into the same node", () => {
  let merged = false;
  vi.mocked(Range.prototype.getBoundingClientRect).mockImplementation(
    function (this: Range) {
      return {
        width: 8,
        height: 16,
        top:
          glyphTop -
          scroller.scrollTop +
          (merged && this.startOffset === 3 ? 250 : 0),
      } as DOMRect;
    },
  );
  const prefix = document.createTextNode("Earlier ");
  text.parentNode!.insertBefore(prefix, text);
  const { unmount } = mount();
  act(() => frames.shift()!(0));
  // Word-fade cleanup merges the text into the surviving node. Its old
  // offset now names a different glyph even though it is still connected.
  prefix.remove();
  text.textContent = "Earlier A visible reply";
  merged = true;
  act(() => resize([], {} as ResizeObserver));
  expect(scroller.scrollTop).toBe(0);
  unmount();
});

it("bookmarks a painted character, not a space that collapses after wrapping", () => {
  const whitespace = document.createTextNode(" ");
  text.parentNode!.insertBefore(whitespace, text);
  vi.mocked(Range.prototype.getBoundingClientRect).mockImplementation(
    function (this: Range) {
      if (this.startContainer === whitespace && width === 100)
        return { top: 0, width: 0, height: 0 } as DOMRect;
      return {
        top: glyphTop - scroller.scrollTop,
        width: 8,
        height: 16,
      } as DOMRect;
    },
  );
  Object.defineProperty(document, "caretRangeFromPoint", {
    configurable: true,
    value: (x: number, y: number) => {
      const range = document.createRange();
      if (y === 32) range.selectNodeContents(scroller);
      else if (y === 48 && x === width * 0.25) {
        range.setStart(whitespace, 0);
        range.setEnd(whitespace, 1);
      } else {
        range.setStart(text, 3);
        range.setEnd(text, 4);
      }
      return range;
    },
  });
  const { unmount } = mount();
  act(() => frames.shift()!(0));
  width = 100;
  glyphTop = 148;
  act(() => resize([], {} as ResizeObserver));
  expect(scroller.scrollTop).toBe(100);
  unmount();
});

it("does not take another observer's queued correction as the reader's new place", () => {
  const { unmount } = mount();
  act(() => frames.shift()!(0));
  width = 100;
  glyphTop = 148;
  act(() => resize([], {} as ResizeObserver));
  expect(scroller.scrollTop).toBe(100);
  // A queued correction from another layout observer is not user input and
  // must not replace the character retained across a divider drag.
  scroller.scrollTop = 130;
  scroller.dispatchEvent(new Event("scroll"));
  act(() => {
    while (frames.length) frames.shift()!(0);
  });
  act(() => resize([], {} as ResizeObserver));
  expect(scroller.scrollTop).toBe(100);
  unmount();
});

it("keeps the reader's character while a hidden tab rewraps and returns", () => {
  const remember = vi.fn();
  const following = { current: false };
  function Probe({ visible }: { visible: boolean }) {
    useReplyReflowAnchor(scroller, visible, following, remember);
    return null;
  }
  const root = createRoot(host);
  act(() => root.render(createElement(Probe, { visible: true })));
  act(() => frames.shift()!(0));
  act(() => root.render(createElement(Probe, { visible: false })));
  // Hidden, the pane narrows and the reply rewraps. The text near the top of
  // the returning viewport is no longer the character the reader was on.
  width = 100;
  glyphTop = 148;
  caretAt = null;
  act(() => root.render(createElement(Probe, { visible: true })));
  act(() => resize([], {} as ResizeObserver));
  expect(scroller.scrollTop).toBe(100);
  expect(remember).toHaveBeenCalledWith(scroller);
  act(() => root.unmount());
});

it("leaves a transcript that follows the newest output alone", () => {
  const { remember, unmount } = mount({ current: true });
  act(() => frames.shift()!(0));
  width = 100;
  glyphTop = 148;
  act(() => resize([], {} as ResizeObserver));
  expect(scroller.scrollTop).toBe(0);
  expect(remember).not.toHaveBeenCalled();
  unmount();
});
