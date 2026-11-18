// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhoneWorkers, workingCount } from "./PhoneWorkers";
import type { LiveAgent } from "../../features/sessions/model/liveAgents";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const agent = (id: string, title: string, done = false): LiveAgent => ({
  id,
  cwd: "D:/Projects/incord-code",
  title,
  harness: "claude",
  activity: "Editing rules.rs",
  needsApproval: false,
  done,
});

const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes(text));

const now = 1_000_000;
const terminal = {
  session: "t1",
  cwd: "D:\\Projects\\watchman",
  lastMs: now - 5_000,
  items: [
    { atMs: now - 9_000, kind: "prompt" as const, text: "check the relay" },
    { atMs: now - 5_000, kind: "tool" as const, text: "Bash · Read the relay log" },
  ],
};
const idleTerminal = { session: "t2", cwd: "D:/Projects/old", lastMs: now - 3_600_000, items: [] };

describe("the phone's Workers", () => {
  it("counts what is working: unfinished sessions and terminals active lately", () => {
    expect(workingCount([agent("s1", "a"), agent("s2", "b", true)], [terminal, idleTerminal], now)).toBe(2);
    expect(workingCount([], [], now)).toBe(0);
  });

  it("opens a Watchman session in the main view", () => {
    const onSelectAgent = vi.fn();
    act(() =>
      root.render(
        createElement(PhoneWorkers, {
          agents: [agent("s1", "Fix the quote check"), agent("s2", "Old run", true)],
          terminals: [],
          now,
          onSelectAgent,
        }),
      ),
    );
    expect(container.textContent).toContain("Editing rules.rs");
    expect(button("Old run")?.textContent).toContain("Finished");
    act(() => button("Fix the quote check")!.click());
    expect(onSelectAgent).toHaveBeenCalledWith("s1");
  });

  it("lists the agents running in a terminal and opens one's live feed in place", () => {
    act(() =>
      root.render(createElement(PhoneWorkers, { agents: [], terminals: [terminal, idleTerminal], now, onSelectAgent: vi.fn() })),
    );
    expect(container.textContent).toContain("In a terminal");
    expect(button("watchman")?.textContent).toContain("Bash · Read the relay log");
    expect(container.textContent).not.toContain("check the relay");

    act(() => button("watchman")!.click());
    expect(button("watchman")?.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("check the relay");
  });

  it("says so when nothing is at work", () => {
    act(() => root.render(createElement(PhoneWorkers, { agents: [], terminals: [], now, onSelectAgent: vi.fn() })));
    expect(container.textContent).toContain("No agents at work right now.");
  });
});
