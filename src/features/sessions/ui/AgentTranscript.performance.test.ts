// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
import { AgentTranscript } from "./AgentTranscript";

// Every render of the transcript body reads the selection hook once, so its
// call count is the number of times the body rendered.
const renders = vi.hoisted(() => ({ count: 0 }));
vi.mock("../hooks/useTranscriptSelection", () => ({
  useTranscriptSelection: () => {
    renders.count += 1;
    return { selection: null, dismissSelection: () => undefined };
  },
}));
vi.mock("./AgentMarkdown", () => ({
  AgentMarkdown: ({ text }: { text: string }) =>
    createElement("div", null, text),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  renders.count = 0;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("does not rebuild an unchanged visible transcript when its parent updates", () => {
  const blocks: Block[] = [{ id: "u", role: "user", text: "Hello" }];
  act(() =>
    root.render(createElement(AgentTranscript, { blocks, visible: true })),
  );
  renders.count = 0;
  for (let i = 0; i < 20; i++) {
    act(() =>
      root.render(createElement(AgentTranscript, { blocks, visible: true })),
    );
  }
  expect(renders.count).toBe(0);
});

it("still renders a visible transcript whose blocks changed", () => {
  const blocks: Block[] = [{ id: "u", role: "user", text: "Hello" }];
  act(() =>
    root.render(createElement(AgentTranscript, { blocks, visible: true })),
  );
  renders.count = 0;
  act(() =>
    root.render(
      createElement(AgentTranscript, {
        blocks: [...blocks, { id: "a", role: "assistant", text: "Hi" }],
        visible: true,
      }),
    ),
  );
  expect(renders.count).toBeGreaterThan(0);
  expect(container.textContent).toContain("Hi");
});
