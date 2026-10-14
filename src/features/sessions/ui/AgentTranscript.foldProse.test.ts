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

describe("prose folded into the work trail", () => {
  it("marks a mid-turn note as process, leaving the answer at full strength", () => {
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

    // The trail stays collapsed until asked for, so none of what it holds —
    // the note included — is in the DOM yet.
    expect(container.querySelector(".zen-fold-prose")).toBeNull();
    const toggle = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Show the work"]',
    )!;
    expect(toggle).not.toBeNull();

    act(() => toggle.click());

    // Only the mid-turn note carries the marker; the tool rows it sits
    // between stay ordinary rail entries.
    const prose = container.querySelectorAll(".zen-fold-prose");
    expect(prose).toHaveLength(1);
    expect(prose[0].textContent).toContain("Trying the other config.");
    expect(prose[0].textContent).not.toContain(
      "The investigation is complete.",
    );

    // The answer renders the same markdown root, outside the demoted wrapper.
    const answer = Array.from(
      container.querySelectorAll(".agent-markdown"),
    ).find((el) => el.textContent?.includes("The investigation is complete."));
    expect(answer).not.toBeUndefined();
    expect(answer?.closest(".zen-fold-prose")).toBeNull();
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
