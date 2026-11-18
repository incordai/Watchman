// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
import { AgentTranscript } from "./AgentTranscript";

vi.mock("../hooks/useTranscriptLayout", () => ({
  useTranscriptLayout: () => "full",
}));
vi.mock("../hooks/useTranscriptAnchor", () => ({
  useTranscriptAnchor: () => false,
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

/** A Chat reply on its way: the question, and an answer with nothing in it yet (ChatPage.tsx `blocks`). */
const waiting: Block[] = [
  { id: "u1", role: "user", text: "New movies this week?" },
  { id: "a1", role: "assistant", text: "", streaming: true },
];

const liveLine = () => container.querySelector('[role="status"]')?.textContent ?? "";

describe("the reply's live line", () => {
  it("says what the web search is doing, inside the conversation, while the reply is on its way", () => {
    const status = "Researching 1/2 with the local web reader: new movies this week";
    flushSync(() =>
      root.render(createElement(AgentTranscript, { blocks: waiting, busy: true, visible: true, liveStatus: status })),
    );
    expect(liveLine()).toContain(status);
    expect(liveLine()).not.toMatch(/working for/i);
  });

  it("is the clock again once there is nothing to say", () => {
    flushSync(() => root.render(createElement(AgentTranscript, { blocks: waiting, busy: true, visible: true })));
    expect(liveLine()).toMatch(/working for/i);
  });
});
