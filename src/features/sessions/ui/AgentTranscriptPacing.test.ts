// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
import { AgentTranscript } from "./AgentTranscript";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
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
  vi.useRealTimers();
});

function tool(id: string): Block {
  return {
    id,
    role: "tool",
    text: `Run ${id}`,
    tool: { kind: "shell", status: "in_progress" },
  };
}

function render(blocks: Block[], busy = true, visible = true) {
  act(() =>
    root.render(createElement(AgentTranscript, { blocks, busy, visible })),
  );
}

function stages() {
  return [...container.querySelectorAll(".zen-phase-step")].map((step) =>
    step.hasAttribute("data-waiting")
      ? "waiting"
      : step.hasAttribute("data-entering")
        ? "entering"
        : "settled",
  );
}

it("paces a burst of tool calls so each enters after the one before it", () => {
  const head: Block[] = [
    { id: "user", role: "user", text: "Review the diff" },
    { id: "intro", role: "assistant", text: "Checking the repo first." },
    tool("first"),
  ];
  render(head);
  render([...head, tool("second"), tool("third"), tool("fourth")]);

  // What was on screen when the group mounted is history; the burst queues.
  expect(stages()).toEqual(["settled", "entering", "waiting", "waiting"]);

  // Later renders must not cut the queue short.
  render([...head, tool("second"), tool("third"), tool("fourth")]);
  expect(stages()).toEqual(["settled", "entering", "waiting", "waiting"]);

  act(() => vi.advanceTimersByTime(480));
  expect(stages()).toEqual(["settled", "entering", "entering", "waiting"]);

  act(() => vi.advanceTimersByTime(480));
  expect(stages()).toEqual(["settled", "entering", "entering", "entering"]);
});

it("does not replay or play in tool calls when their tab comes back", () => {
  const head: Block[] = [
    { id: "user", role: "user", text: "Review the diff" },
    { id: "intro", role: "assistant", text: "Checking the repo first." },
    tool("first"),
  ];
  const burst = [...head, tool("second"), tool("third")];
  render(head);
  render(burst);
  expect(stages()).toEqual(["settled", "entering", "waiting"]);

  // Leaving cuts the entrances short; they must not start over on return.
  render(burst, true, false);
  expect(stages()).toEqual(["settled", "settled", "settled"]);

  // Steps that ran while the tab was hidden land just after it returns.
  render(burst);
  render([...burst, tool("fourth"), tool("fifth")]);
  expect(stages()).toEqual([
    "settled",
    "settled",
    "settled",
    "settled",
    "settled",
  ]);

  // Once caught up, a step you watch arrive still enters.
  act(() => vi.advanceTimersByTime(1_000));
  render([...burst, tool("fourth"), tool("fifth"), tool("sixth")]);
  expect(stages().at(-1)).toBe("entering");
});

it("does not fold or unfold a turn's status line as its tab hides and returns", () => {
  const running: Block[] = [
    { id: "user", role: "user", text: "Review the diff" },
    { id: "intro", role: "assistant", text: "Checking the repo first." },
    tool("first"),
  ];
  const animating = () =>
    container.querySelectorAll(
      '[data-fold-state="closing"], [data-fold-state="opening"]',
    ).length;
  render(running);
  const rows = container.querySelectorAll("[data-fold-state]").length;
  expect(rows).toBeGreaterThan(0);
  // The live status line hides with its tab. Nobody watches that change, and
  // opening it again on return would push the whole reply down the screen.
  render(running, true, false);
  expect(animating()).toBe(0);
  render(running);
  expect(animating()).toBe(0);
  expect(container.querySelectorAll("[data-fold-state]").length).toBe(rows);
});
