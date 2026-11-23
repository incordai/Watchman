// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { leadRunNotice, resumesByItself, WATCHMAN_GONE_PAUSE } from "./leadRunNotice";
import type { OrchestrationRun, OrchestrationTask } from "./orchestrationState";

/*
 * THE RUN'S STATE ABOVE ITS LEAD'S COMPOSER (the owner, 2026-11-22): a paused run with a failed worker, said in plain words
 * with Resume and Stop run, never a blocked composer. The Mac's stuck lead: "Run interrupted while Watchman was not running.
 * Worker checkouts were retained; Resume will continue them." and a worker that failed on "no commit yet".
 */

const task = (over: Partial<OrchestrationTask> = {}): OrchestrationTask => ({
  id: "t1",
  sessionId: "w1",
  title: "Set up the project",
  harness: "codex",
  model: "codex:one",
  prompt: "Do it",
  files: [],
  scopes: [],
  dependsOn: [],
  status: "running",
  accepted: false,
  result: "",
  delivered: false,
  ...over,
});

const run = (over: Partial<OrchestrationRun> = {}): OrchestrationRun => ({
  version: 2,
  leadId: "lead",
  cwd: "/repo",
  status: "active",
  allowedHarnesses: ["codex"],
  maxWorkers: 2,
  cli: "codex",
  tasks: [task()],
  continuations: 0,
  requests: {},
  ...over,
});

describe("leadRunNotice", () => {
  // Fails if the Mac's stuck lead says nothing: paused, interrupted, a worker that failed.
  it("says a paused run in plain words with the engine's reason and the failed worker, with Resume and Stop run", () => {
    const notice = leadRunNotice(
      run({
        status: "paused",
        error: "Run interrupted while Watchman was not running. Worker checkouts were retained; Resume will continue them.",
        tasks: [task({ status: "failed", error: "This repository has no commit yet, and every worker's worktree is made from its last commit." })],
      }),
    );
    expect(notice).toMatchObject({ state: "paused", title: "This orchestration run is paused", canResume: true, canStop: true });
    expect(notice!.details[0]).toBe("Run interrupted while Watchman was not running. Worker checkouts were retained; Resume will continue them.");
    expect(notice!.details[1]).toBe("Set up the project failed: This repository has no commit yet, and every worker's worktree is made from its last commit.");
  });

  it("says a paused run with no reason of its own", () => {
    expect(leadRunNotice(run({ status: "paused" }))).toMatchObject({ state: "paused", details: [], canResume: true, canStop: true });
  });

  // Fails if a worker that failed in a run that goes on is not said, or Resume is offered for a run that is not paused.
  it("says a failed worker of a run that is not paused, with Stop run only", () => {
    const notice = leadRunNotice(run({ tasks: [task({ status: "failed", error: "The model did not answer." }), task({ id: "t2", title: "Tests", status: "failed" })] }));
    expect(notice).toMatchObject({ state: "failed", title: "2 agents of this run failed", canResume: false, canStop: true });
    expect(notice!.details).toEqual(["Set up the project failed: The model did not answer.", "Tests failed: it gave no reason"]);
    expect(leadRunNotice(run({ tasks: [task({ status: "failed" })] }))?.title).toBe("An agent of this run failed");
    // A stopped run with a failed worker cannot be stopped again.
    expect(leadRunNotice(run({ status: "stopped", tasks: [task({ status: "failed" })] }))).toMatchObject({ canStop: false, canResume: false });
  });

  // Fails if a run that is well, finished or missing gets a notice.
  it("says nothing of a run that is well, finished, or none", () => {
    expect(leadRunNotice(run())).toBeNull();
    expect(leadRunNotice(run({ status: "finished", tasks: [task({ status: "failed" })] }))).toBeNull();
    expect(leadRunNotice(run({ status: "stopped" }))).toBeNull();
    expect(leadRunNotice(undefined)).toBeNull();
  });

  it("keeps a long git message to one readable line", () => {
    const long = `fatal: ${"x ".repeat(300)}`;
    const notice = leadRunNotice(run({ status: "paused", error: long }));
    expect(notice!.details[0]!.length).toBeLessThanOrEqual(220);
    expect(notice!.details[0]!.endsWith("…")).toBe(true);
  });
});

/*
 * A RUN PAUSED ONLY BECAUSE WATCHMAN WAS GONE RESUMES BY ITSELF (the owner, 2026-11-22: "in the first runs it always
 * retried to resume"). Both pauses of that kind: the engine's recovery and Watchman's own at start. A run paused for any
 * other reason, or not paused, waits for the owner.
 */
describe("resumesByItself", () => {
  it("resumes a run the engine held while Watchman was gone", () => {
    expect(resumesByItself(run({ status: "paused", lastPauseReason: "Watchman stopped while the orchestration run was active." }))).toBe(true);
  });

  it("resumes a run Watchman paused at start for having left it active", () => {
    const reason = `${WATCHMAN_GONE_PAUSE}. Worker checkouts were retained; Resume will continue them.`;
    expect(resumesByItself(run({ status: "paused", lastPauseReason: reason }))).toBe(true);
  });

  it("leaves a run paused for another reason to the owner, and never touches one that is not paused", () => {
    expect(resumesByItself(run({ status: "paused", lastPauseReason: "Provider unavailable" }))).toBe(false);
    expect(resumesByItself(run({ status: "paused" }))).toBe(false);
    expect(resumesByItself(run({ status: "stopped", lastPauseReason: WATCHMAN_GONE_PAUSE }))).toBe(false);
    expect(resumesByItself(run({ status: "active", lastPauseReason: WATCHMAN_GONE_PAUSE }))).toBe(false);
    expect(resumesByItself(undefined)).toBe(false);
  });
});
