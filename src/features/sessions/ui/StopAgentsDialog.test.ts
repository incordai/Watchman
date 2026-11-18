// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkingAgent } from "../model/workingAgents";

vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock("../../source-control/hooks/useProjectBranches", () => ({
  useProjectBranchesState: () => ({
    branches: { current: "main", detached: false, branches: [] },
    settled: true,
  }),
}));

import { ComposerAction } from "./Composer";
import { StopAgentsDialog } from "./StopAgentsDialog";

/*
 * The Stop button's choice (the owner, 2026-11-13), through the real button
 * and dialog: one agent working stops with no question; two or more open the
 * choice; Stop all stops everything; picking one calls for only that one.
 */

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

const lead: WorkingAgent = {
  id: "lead",
  kind: "lead",
  name: "Lead agent",
  harness: "claude",
  doing: "Editing src/app.ts",
  startedAt: Date.now() - 125_000,
  alone: false,
  sessionId: "chat",
};
const worker: WorkingAgent = {
  id: "worker:w1",
  kind: "worker",
  name: "Parser worker",
  harness: "codex",
  doing: "Write the parser",
  startedAt: Date.now() - 30_000,
  alone: true,
  sessionId: "w1",
};
const insideLead: WorkingAgent = {
  id: "subagent:c1",
  kind: "subagent",
  name: "Security review",
  harness: "claude",
  doing: "Read src/a.ts",
  alone: false,
  sessionId: "chat",
  callId: "c1",
};

const click = (element: Element | null | undefined) => {
  if (!element) throw new Error("element not found");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
};
const button = (label: string) =>
  [...document.body.querySelectorAll("button")].find((entry) => entry.textContent?.startsWith(label));
const dialog = () => document.body.querySelector('[role="dialog"]');

function renderAction(agents: readonly WorkingAgent[]) {
  const onStop = vi.fn();
  const onStopAgents = vi.fn();
  act(() =>
    root.render(
      createElement(ComposerAction, {
        busy: true,
        hasValue: false,
        onSend: vi.fn(),
        onStop,
        workingAgents: () => agents,
        onStopAgents,
      }),
    ),
  );
  return { onStop, onStopAgents };
}

describe("the Stop button", () => {
  // Fails if one agent working asks a question, or does not stop.
  it("stops one working agent at once, with no chooser", () => {
    const { onStop, onStopAgents } = renderAction([lead]);
    click(container.querySelector('button[aria-label="Stop"]'));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onStopAgents).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });

  // Fails if two agents are stopped without asking.
  it("opens the chooser for two or more, and stops nothing yet", () => {
    const { onStop, onStopAgents } = renderAction([lead, worker]);
    click(container.querySelector('button[aria-label="Stop"]'));
    expect(dialog()).not.toBeNull();
    expect(document.body.textContent).toContain("Stop which agents?");
    expect(onStop).not.toHaveBeenCalled();
    expect(onStopAgents).not.toHaveBeenCalled();
  });

  // Fails if "Stop all" is not what Stop always did (one call that stops every agent), or leaves the chooser open.
  it("Stop all stops every agent through the one existing stop", () => {
    const { onStop, onStopAgents } = renderAction([lead, worker, insideLead]);
    click(container.querySelector('button[aria-label="Stop"]'));
    click(button("Stop all"));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onStopAgents).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });

  // Fails if picking one stops all, or stops one that was not picked.
  it("stops only the picked agent and leaves the others to run", () => {
    const { onStop, onStopAgents } = renderAction([lead, worker, insideLead]);
    click(container.querySelector('button[aria-label="Stop"]'));
    expect((button("Stop selected") as HTMLButtonElement).disabled).toBe(true);
    click(document.body.querySelector('input[aria-label="Stop Parser worker"]'));
    expect((button("Stop selected") as HTMLButtonElement).disabled).toBe(false);
    click(button("Stop selected"));
    expect(onStopAgents).toHaveBeenCalledTimes(1);
    expect(onStopAgents).toHaveBeenCalledWith(["worker:w1"]);
    expect(onStop).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });

  // Fails if Cancel stops anything.
  it("Cancel closes the chooser and stops nothing", () => {
    const { onStop, onStopAgents } = renderAction([lead, worker]);
    click(container.querySelector('button[aria-label="Stop"]'));
    click(button("Cancel"));
    expect(dialog()).toBeNull();
    expect(onStop).not.toHaveBeenCalled();
    expect(onStopAgents).not.toHaveBeenCalled();
  });
});

describe("the chooser's list", () => {
  function show(agents: readonly WorkingAgent[]) {
    act(() =>
      root.render(
        createElement(StopAgentsDialog, {
          getAgents: () => agents,
          onStopAll: vi.fn(),
          onStopSome: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
  }

  // Fails if an agent's name, CLI, work or run time is missing from its row.
  it("shows each agent's name, CLI, what it is doing and how long it has run", () => {
    show([lead, worker]);
    const rows = [...document.body.querySelectorAll("[data-agent]")];
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("Lead agent");
    expect(rows[0].textContent).toContain("Claude");
    expect(rows[0].textContent).toContain("Editing src/app.ts");
    expect(rows[0].textContent).toMatch(/2m 5s|2m 6s/);
    expect(rows[1].textContent).toContain("Parser worker");
    expect(rows[1].textContent).toContain("Codex");
    expect(rows[1].textContent).toContain("Write the parser");
    // The row's text has no spaces between its lines, so the run time is read right after the CLI.
    expect(rows[1].textContent).toMatch(/Codex · 3\ds/);
  });

  // Fails if an agent with no stop of its own gets a box, or is not told why.
  it("shows an agent that cannot be stopped alone without a box, and says it stops with its lead", () => {
    show([lead, worker, insideLead]);
    expect(document.body.querySelector('input[aria-label="Stop Security review"]')).toBeNull();
    expect(document.body.querySelector('input[aria-label="Stop Lead agent"]')).toBeNull();
    expect(document.body.querySelector('input[aria-label="Stop Parser worker"]')).not.toBeNull();
    const notAlone = [...document.body.querySelectorAll("[data-not-alone]")].map((entry) => entry.textContent);
    expect(notAlone).toHaveLength(2);
    expect(notAlone.some((text) => /stops with its lead/.test(text ?? ""))).toBe(true);
  });

  // Fails if "Stop selected" is offered when nothing can be stopped alone.
  it("offers only Stop all when no agent can be stopped alone", () => {
    show([lead, insideLead]);
    expect(button("Stop selected")).toBeUndefined();
    expect(button("Stop all")).toBeDefined();
  });
});
