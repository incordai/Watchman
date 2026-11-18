// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
import { AgentTranscript } from "./AgentTranscript";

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
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function tool(id: string): Block {
  return {
    id,
    role: "tool",
    text: `Inspect ${id}`,
    tool: { kind: "shell", status: "completed" },
  };
}

describe("messages inside the work trail", () => {
  it("keeps a mid-turn note on view while the tool work around it folds", () => {
    const blocks: Block[] = [
      { id: "user", role: "user", text: "Keep me posted" },
      tool("t1"),
      { id: "note", role: "assistant", text: "Trying the other config." },
      tool("t2"),
      {
        id: "answer",
        role: "assistant",
        text: "The investigation is complete.",
      },
    ];
    act(() => root.render(createElement(AgentTranscript, { blocks })));

    const messages = () =>
      Array.from(container.querySelectorAll(".agent-markdown")).map(
        (el) => el.textContent,
      );
    // Collapsed: every message the agent wrote is on view, in order, while
    // the tool rows wait behind the fold line.
    expect(messages()).toEqual([
      "Trying the other config.",
      "The investigation is complete.",
    ]);
    expect(container.textContent).not.toContain("Inspect t1");
    expect(container.textContent).not.toContain("Inspect t2");
    const toggle = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Show the work"]',
    )!;
    expect(toggle).not.toBeNull();

    act(() => toggle.click());

    // Opened: the tool rows join the note, which is not repeated.
    expect(messages()).toEqual([
      "Trying the other config.",
      "The investigation is complete.",
    ]);
    expect(container.textContent).toContain("Inspect t1");
    expect(container.textContent).toContain("Inspect t2");
  });

  it("does not repeat a thought's first paragraph above it once opened", () => {
    const blocks: Block[] = [
      { id: "user", role: "user", text: "Fix the build" },
      tool("before"),
      {
        id: "thought",
        role: "reasoning",
        text: "Check the config first.\n\nThen run the tests.",
      },
      tool("after"),
      { id: "answer", role: "assistant", text: "Done." },
    ];
    act(() => root.render(createElement(AgentTranscript, { blocks })));
    act(() =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Show the work"]')!
        .click(),
    );
    act(() =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label^="Show the steps for"]')!
        .click(),
    );
    const row = container.querySelector<HTMLButtonElement>(
      '[aria-label="Show thinking: Check the config first."]',
    )!;
    expect(row).not.toBeNull();

    act(() => row.click());

    expect(row.getAttribute("aria-label")).toBe("Hide thinking");
    expect(row.textContent).toBe("Thinking");
    expect(
      container.textContent?.split("Check the config first."),
    ).toHaveLength(2);
    expect(container.textContent).toContain("Then run the tests.");
  });
});
