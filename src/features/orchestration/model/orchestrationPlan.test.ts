// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  failedProposal,
  formatEstimate,
  ORCH_CARD_WAIT_STATUS_KEY,
  planEstimate,
  proposalBlock,
  researchMoreNote,
  replacedByResearch,
  TALK_MORE_PROMPT,
  validateOrchestrationSettings,
  withOrchestrationProposal,
  type OrchestrationProposal,
  type ProposedTask,
} from "./orchestrationPlan";
import { newSession } from "../../sessions/model/session";
import { sanitizeSessionForPersist } from "../../sessions/data/sessionStore";
import { stopStreaming } from "../../../integrations/harness/core/apply";

// The card as Watchman shows it. The plan itself is the engine's, the one orchestrator (the owner, 2026-11-18): its
// planning prompt, modules, roles and explanation rules and the judging of the lead's answer are tested in Inmem
// (`agents/orchestration/plan_tests.rs`, ported from the planner tests that were here), and the card's trip to and from
// the engine in `engine/engineProposal.test.ts`.

const draft: OrchestrationProposal = {
  version: 1,
  leadId: "lead",
  cwd: "/repo",
  request: "Build settings",
  author: { harness: "claude", model: "claude:test", name: "Lead" },
  settings: { choices: [{ harness: "codex", model: "codex:test", name: "Worker" }], maxWorkers: 2 },
  status: "planning",
  title: "Planning",
  summary: "",
  tasks: [],
};
const task: ProposedTask = {
  id: "ui",
  title: "Settings UI",
  prompt: "Build the view",
  harness: "codex",
  model: "codex:test",
  files: ["src/settings"],
  dependsOn: [],
  test: "npm test -- settings: every settings test passes",
};

// Gap 6 of orchestration-check.md: never more than 3 workers (the engine's sub-agent maximum), and
// never more than the owner's limit the card carries.
describe("the card's worker settings", () => {
  const choices = [{ harness: "codex", model: "codex:test", name: "Worker" }];
  it("takes 1 to 3 workers, and no more than the owner's limit", () => {
    expect(validateOrchestrationSettings({ maxWorkers: 3, choices }).maxWorkers).toBe(3);
    expect(() => validateOrchestrationSettings({ maxWorkers: 4, choices })).toThrow(/1 to 3/);
    expect(validateOrchestrationSettings({ maxWorkers: 2, workerLimit: 2, choices })).toMatchObject({ maxWorkers: 2, workerLimit: 2 });
    expect(() => validateOrchestrationSettings({ maxWorkers: 3, workerLimit: 2, choices })).toThrow(/1 to 2/);
    expect(() => validateOrchestrationSettings({ maxWorkers: 1, workerLimit: 5, choices })).toThrow(/limit/);
  });

  // The owner's roles (question 1): sent to the engine only as exact catalog pairs.
  it("keeps a role only when it is one of the choices, and a card without roles has none", () => {
    const pairs = [
      { harness: "claude", model: "sonnet", name: "Sonnet" },
      { harness: "claude", model: "haiku", name: "Haiku" },
    ];
    const settings = validateOrchestrationSettings({
      maxWorkers: 2,
      choices: pairs,
      roles: { builder: pairs[0], reader: { harness: "claude", model: "not-listed", name: "x" } },
    });
    expect(settings.roles).toEqual({ builder: pairs[0] });
    expect(validateOrchestrationSettings({ maxWorkers: 2, choices: pairs }).roles).toBeUndefined();
  });
});

// Modules (questions 5 and 7): the card shows the plan's estimate before Go.
describe("the plan's estimate on the card", () => {
  it("sums the modules' estimates, counting the modules that gave none apart", () => {
    const tasks = [
      { ...task, id: "a", estimate: 40000 },
      { ...task, id: "b", estimate: 1_250_000 },
      { ...task, id: "c" },
    ];
    expect(planEstimate(tasks)).toEqual({ total: 1_290_000, missing: 1 });
    expect([formatEstimate(850), formatEstimate(40000), formatEstimate(1_290_000)]).toEqual(["850", "40k", "1.3M"]);
  });
});

// The owner's rule (2026-11-17): the card offers Go, Talk more and Research more.
describe("Talk more and Research more", () => {
  it("tells the lead that Talk more is talk, not a start", () => {
    expect(TALK_MORE_PROMPT).toMatch(/plain words/);
    expect(TALK_MORE_PROMPT).toMatch(/Do not start workers/);
    expect(TALK_MORE_PROMPT).toMatch(/Go/);
  });

  it("asks for research from the card the owner read", () => {
    const previous = { ...draft, status: "ready" as const, title: "Settings plan", explanation: "Two tasks.", tasks: [task] };
    const note = researchMoreNote(previous);
    expect(note).toContain("Research more");
    expect(note).toContain("Settings plan");
    expect(note).toContain("Two tasks.");
  });

  // Research more closes the card it was pressed on: only the new card can be started.
  it("closes the card Research more was pressed on, and only a ready one", () => {
    const ready = { ...draft, status: "ready" as const, title: "Settings plan", tasks: [] };
    expect(replacedByResearch(ready)).toEqual({ ...ready, status: "replaced" });
    for (const status of ["planning", "invalid", "starting", "approved"] as const) {
      expect(replacedByResearch({ ...ready, status })).toBeNull();
    }
  });
});

describe("a card in a session", () => {
  it("a card the engine could not plan says why, and keeps the end of the lead's answer", () => {
    const failed = failedProposal(draft, "/repo is in no Incord project", "x".repeat(250_000));
    expect(failed).toMatchObject({ status: "invalid", error: "/repo is in no Incord project" });
    expect(failed.response).toHaveLength(200_000);
    expect(failedProposal(draft, "The lead could not finish planning.").response).toBeUndefined();
  });

  it("keeps edits and assignments through persistence", () => {
    const proposal = { ...draft, status: "ready" as const, title: "Settings", tasks: [{ ...task, prompt: "User edited the instructions" }] };
    const session = { ...newSession("claude", "/repo"), blocks: [proposalBlock("proposal", proposal)] };
    expect(sanitizeSessionForPersist(session).blocks[0].orchestration).toEqual(proposal);
  });

  it("makes interrupted planning non-executable on stop and reload", () => {
    const session = { ...newSession("claude", "/repo"), busy: true, blocks: [proposalBlock("proposal", draft)] };
    expect(stopStreaming(session).blocks[0].orchestration?.status).toBe("invalid");
    expect(sanitizeSessionForPersist(session).blocks[0].orchestration?.status).toBe("invalid");
  });

  it("updates stale 'Waiting for your answer on the card' status when the Go card becomes ready, starting, or approved", () => {
    const base = {
      ...newSession("claude", "/repo"),
      blocks: [
        proposalBlock("proposal", draft),
        { id: "wait-1", role: "system" as const, text: "Waiting for your answer on the card" },
      ],
    };

    const ready = withOrchestrationProposal(base, "proposal", { ...draft, status: "ready", title: "Ready plan" });
    expect(ready.blocks[1]).toMatchObject({
      role: "system",
      statusKey: ORCH_CARD_WAIT_STATUS_KEY,
      text: "Go card ready — review the plan and press Go to start work.",
    });

    const starting = withOrchestrationProposal(ready, "proposal", { ...draft, status: "starting", title: "Ready plan" });
    expect(starting.blocks[1]?.text).toBe("Go confirmed — starting work now…");

    const approved = withOrchestrationProposal(starting, "proposal", { ...draft, status: "approved", title: "Ready plan" });
    expect(approved.blocks[1]?.text).toBe("Starting work — orchestration run started.");

    const invalidated = withOrchestrationProposal(base, "proposal", { ...draft, status: "invalid", error: "Failed" });
    expect(invalidated.blocks).toHaveLength(1);
  });
});
