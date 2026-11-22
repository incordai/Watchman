// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrchestrationRun } from "../model/orchestrationState";

const state = vi.hoisted(() => ({ runs: [] as unknown[], listeners: new Set<() => void>() }));
vi.mock("../model/orchestrator", () => ({
  orchestrator: {
    subscribe: (listener: () => void) => {
      state.listeners.add(listener);
      return () => state.listeners.delete(listener);
    },
    snapshot: () => state.runs,
    start: vi.fn(async () => {}),
    stopRun: vi.fn(async () => {}),
    resumeBlocker: vi.fn(() => undefined),
    resumeLeadBusy: vi.fn(() => false),
  },
}));

import { orchestrator } from "../model/orchestrator";
import { LeadRunNotice } from "./LeadRunNotice";

/*
 * ABOVE THE LEAD'S COMPOSER (the owner, 2026-11-22): where its run stands when it is not well, in plain words, with Resume and
 * Stop run; the composer is never blocked by it.
 */

const run = (over: Partial<OrchestrationRun> = {}): OrchestrationRun => ({
  version: 2,
  leadId: "lead",
  cwd: "/repo",
  status: "paused",
  allowedHarnesses: ["codex"],
  maxWorkers: 3,
  cli: "codex",
  tasks: [
    {
      id: "t1",
      sessionId: "w1",
      title: "Set up the project",
      harness: "codex",
      model: "codex:one",
      prompt: "Do it",
      files: [],
      scopes: [],
      dependsOn: [],
      status: "failed",
      accepted: false,
      result: "",
      error: "This repository has no commit yet, and every worker's worktree is made from its last commit.",
      delivered: false,
    },
  ],
  error: "Run interrupted while Watchman was not running. Worker checkouts were retained; Resume will continue them.",
  continuations: 0,
  requests: {},
  ...over,
});

describe("LeadRunNotice", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    state.runs = [];
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.mocked(orchestrator.start).mockClear();
    vi.mocked(orchestrator.stopRun).mockClear();
    vi.mocked(orchestrator.resumeBlocker).mockReturnValue(undefined);
    vi.mocked(orchestrator.resumeLeadBusy).mockReturnValue(false);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const show = async (leadId = "lead") => act(async () => root.render(createElement(LeadRunNotice, { leadId })));
  const notice = () => container.querySelector<HTMLElement>("[data-lead-run-notice]");
  const press = (selector: string) => act(async () => container.querySelector<HTMLButtonElement>(selector)!.click());

  // Fails if the Mac's stuck lead shows nothing: the owner must read what happened and have Resume and Stop run.
  it("says a paused run in plain words, what happened, that the owner can still write, with Resume and Stop run", async () => {
    state.runs = [run()];
    await show();
    expect(notice()?.dataset.leadRunNotice).toBe("paused");
    expect(notice()?.textContent).toContain("This orchestration run is paused");
    expect(notice()?.textContent).toContain("Run interrupted while Watchman was not running. Worker checkouts were retained; Resume will continue them.");
    // The failed worker's own words are one tap away, not shouted.
    expect(notice()?.querySelector("details")?.textContent).toContain("Set up the project failed: This repository has no commit yet");
    expect(notice()?.textContent).toContain("You can still write to the lead here: your message goes to it.");
    expect(container.querySelector("[data-lead-run-resume]")?.textContent).toBe("Resume");
    expect(container.querySelector("[data-lead-run-stop]")?.textContent).toBe("Stop run");
  });

  // Fails if Resume does not continue the run with its own worker limit, or Stop run does not stop it.
  it("Resume continues the run and Stop run stops it", async () => {
    state.runs = [run()];
    await show();
    await press("[data-lead-run-resume]");
    expect(orchestrator.start).toHaveBeenCalledWith("lead", 3);
    await press("[data-lead-run-stop]");
    expect(orchestrator.stopRun).toHaveBeenCalledWith("lead");
  });

  // Fails if Resume is pressed while the lead's interrupted turn or another conversation still runs, as the sidebar guards.
  it("holds Resume while the lead's turn finishes or another conversation is running, and says which", async () => {
    state.runs = [run()];
    vi.mocked(orchestrator.resumeLeadBusy).mockReturnValue(true);
    await show();
    expect(container.querySelector<HTMLButtonElement>("[data-lead-run-resume]")!.disabled).toBe(true);
    vi.mocked(orchestrator.resumeLeadBusy).mockReturnValue(false);
    vi.mocked(orchestrator.resumeBlocker).mockReturnValue({ id: "other", title: "Docs session" } as never);
    await show();
    expect(container.textContent).toContain("Docs session is still running in this project.");
    expect(container.querySelector<HTMLButtonElement>("[data-lead-run-resume]")!.disabled).toBe(true);
  });

  // Fails if a refused Resume is swallowed.
  it("shows why Resume or Stop run failed", async () => {
    state.runs = [run()];
    vi.mocked(orchestrator.start).mockRejectedValueOnce(new Error("Another run holds this checkout."));
    await show();
    await press("[data-lead-run-resume]");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Another run holds this checkout.");
  });

  it("a failed worker of a run that goes on says so with Stop run and no Resume", async () => {
    state.runs = [run({ status: "active", error: undefined })];
    await show();
    expect(notice()?.dataset.leadRunNotice).toBe("failed");
    expect(container.querySelector("[data-lead-run-resume]")).toBeNull();
    expect(container.querySelector("[data-lead-run-stop]")).not.toBeNull();
  });

  // Fails if a run that is well, finished, none, or another lead's gets a notice.
  it("says nothing for a run that is well, finished or another lead's", async () => {
    state.runs = [run({ status: "active", error: undefined, tasks: [] })];
    await show();
    expect(notice()).toBeNull();
    state.runs = [run({ status: "finished" })];
    await show();
    expect(notice()).toBeNull();
    state.runs = [run()];
    await show("someone-else");
    expect(notice()).toBeNull();
  });
});
