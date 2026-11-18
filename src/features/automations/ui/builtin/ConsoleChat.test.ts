// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Finding } from "../../../memory/model/ownerConsole";

const engine = vi.hoisted(() => ({ findings: [] as Finding[], cleared: [] as string[] }));
vi.mock("../../../memory/model/ownerConsole", async (actual) => ({
  ...(await actual<typeof import("../../../memory/model/ownerConsole")>()),
  fetchFindings: vi.fn(async () => engine.findings),
  clearSolvedFindings: vi.fn(async (folder: string) => {
    engine.cleared.push(folder);
    const before = engine.findings.length;
    engine.findings = engine.findings.filter((f) => f.status !== "resolved" && f.status !== "withdrawn");
    return before - engine.findings.length;
  }),
}));
// The transcript itself is not under test: it lists the block texts it is given.
vi.mock("../../../sessions/ui/AgentTranscript", () => ({
  AgentTranscript: ({ blocks }: { blocks: { id: string; text: string }[] }) =>
    createElement("ul", null, ...blocks.map((b) => createElement("li", { key: b.id }, b.text))),
}));

import { AuditorChat } from "./ConsoleChat";

const finding = (id: string, status: string, updatedAt: number): Finding => ({
  id, file: `src/${id}.rs`, symbol: "", category: "bug", severity: 3, status, rounds: [], updatedAt,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("EventSource", undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  engine.cleared = [];
  engine.findings = [
    finding("live", "open", 1),
    finding("argued", "disputed", 2),
    finding("parked", "needs_human", 3),
    finding("fixed", "resolved", 4),
    finding("dropped", "withdrawn", 5),
  ];
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const render = async () => {
  await act(async () => {
    root.render(createElement(AuditorChat, { folder: "D:/Projects/app", harness: "claude", model: "m" }));
  });
};
const tab = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.startsWith(label))!;
const shown = () => container.querySelector("ul")?.textContent ?? "";
const click = async (el: HTMLElement) => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
};

describe("the Audit page keeps solved findings apart", () => {
  it("counts each tab and opens on what waits on the owner", async () => {
    await render();
    expect(tab("Open").textContent).toBe("Open · 2");
    expect(tab("Needs you").textContent).toBe("Needs you · 1");
    expect(tab("Solved").textContent).toBe("Solved · 2");
    expect(tab("Needs you").getAttribute("aria-selected")).toBe("true");
    expect(shown()).toContain("src/parked.rs");
    expect(shown()).not.toContain("src/live.rs");
  });

  it("never shows a solved finding beside open ones", async () => {
    await render();
    await click(tab("Open"));
    expect(shown()).toContain("src/live.rs");
    expect(shown()).toContain("src/argued.rs");
    expect(shown()).not.toContain("src/fixed.rs");
    expect(shown()).not.toContain("src/dropped.rs");
    await click(tab("Solved"));
    expect(shown()).toContain("src/fixed.rs");
    expect(shown()).toContain("src/dropped.rs");
    expect(shown()).not.toContain("src/live.rs");
  });

  it("clears only the solved ones, and only after a second click", async () => {
    await render();
    await click(tab("Solved"));
    const clear = [...container.querySelectorAll("button")].find((b) => b.textContent === "Clear solved")!;
    await click(clear);
    expect(engine.cleared).toEqual([]);
    expect(clear.textContent).toBe("Delete 2 solved for good?");
    await click(clear);
    expect(engine.cleared).toEqual(["D:/Projects/app"]);
    expect(tab("Solved").textContent).toBe("Solved · 0");
    expect(tab("Open").textContent).toBe("Open · 2");
    expect(tab("Needs you").textContent).toBe("Needs you · 1");
  });
});
