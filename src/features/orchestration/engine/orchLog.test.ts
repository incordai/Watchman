// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { effortOf, proposalLine, runLine, workerLine } from "./orchLog";

/*
 * WATCHMAN LOGS AN ORCHESTRATION (the owner, 2026-11-21): the card opened, the run started and every worker started, each with
 * its model and effort, so the Mac log says what ran on what. Each test names what fails it.
 */

describe("the orchestration log lines", () => {
  // Fails if the lead's model is left out of the card's line: that is how Sonnet-for-Opus went unseen.
  it("name the lead's model on the card and on the run", () => {
    expect(proposalLine({ leadId: "4d048c6f", proposalId: "01M7Y841", author: { harness: "claude", model: "claude-opus" } })).toEqual({
      event: "orch.proposal",
      detail: "lead=4d048c6f proposal=01M7Y841 lead_model=claude:claude-opus effort=-",
    });
    const run = runLine({ leadId: "4d048c6f", runId: "01M7Y88K", proposalId: "01M7Y841", lead: { harness: "claude", model: "claude-opus", settings: { effort: "high" } }, tasks: 2, workers: 2 });
    expect(run).toEqual({
      event: "orch.run.started",
      detail: "lead=4d048c6f run=01M7Y88K proposal=01M7Y841 lead_model=claude:claude-opus effort=high tasks=2 max_workers=2",
    });
  });

  // Fails if a worker's line misses its model or effort, or reads the wrong settings key.
  it("name each worker's model and effort", () => {
    expect(workerLine({ runId: "01M7Y88K", taskId: "physics", sessionId: "01M7Y88KD7V4", worker: { harness: "claude", model: "claude-sonnet", settings: { effort: "high" } } })).toEqual({
      event: "orch.worker.started",
      detail: "run=01M7Y88K task=physics session=01M7Y88KD7V4 worker_model=claude:claude-sonnet effort=high",
    });
    expect(effortOf({ reasoningEffort: "medium" })).toBe("medium");
    expect(effortOf({ thinking: "on" })).toBe("on");
    expect(effortOf({ fast: "yes" })).toBe("-");
    expect(effortOf(undefined)).toBe("-");
  });
});
