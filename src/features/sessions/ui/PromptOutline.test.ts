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
