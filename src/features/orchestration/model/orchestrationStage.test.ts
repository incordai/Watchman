// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  draftingRequest,
  isStageJob,
  planningMessage,
  researchQuestionFor,
  RESEARCH_QUESTION_MAX,
  STAGE_JOBS,
  STAGE_LABEL,
} from "./orchestrationStage";

/*
 * THE ORCHESTRATOR'S STAGES (the owner, 2026-11-21): what each stage sends is fixed here, and the engine tests the same
 * words (`proxy_prd.rs` the_planning_stage_messages_always_ask_for_research; `plan.rs` DOCS_ONLY_RULE).
 */
describe("the stages", () => {
  // Fails if a stage is missing, or Full is treated as a stage job (it is the default flow, not a job).
  it("are Planning, Research and Drafting, each with a label; Full is no stage job", () => {
    expect([...STAGE_JOBS]).toEqual(["planning", "research", "drafting"]);
    for (const job of STAGE_JOBS) expect(isStageJob(job)).toBe(true);
    expect(isStageJob("full")).toBe(false);
    expect(isStageJob(undefined)).toBe(false);
    expect(STAGE_LABEL.full).toBe("Full");
  });
});

describe("planningMessage", () => {
  // Fails if the PRD message does not ask for research whatever the owner typed: the engine researches on those words.
  it("opens with the words that make the proxy research first, for any text", () => {
    for (const typed of ["a small invoicing app", "ok", "yes", "rename milestone 3 to billing"]) {
      const message = planningMessage(typed);
      expect(message.toLowerCase()).toContain("research");
      expect(message.endsWith(typed)).toBe(true);
    }
  });
});

describe("draftingRequest", () => {
  // Fails if the Drafting request can be read as permission to write code or build a milestone.
  it("asks for documents only and forbids code, tests and building", () => {
    const request = draftingRequest("  the PRD and the architecture  ");
    expect(request).toContain("DOCUMENTS ONLY: the PRD and the architecture");
    expect(request).toContain("One task per document");
    expect(request).toContain("No task writes code, tests or configuration");
    expect(request).toContain("nothing builds the project or a roadmap milestone");
  });
});

describe("researchQuestionFor", () => {
  // Fails if a long message is sent whole: the engine's own limit is the one kept.
  it("trims and keeps at most the engine's limit", () => {
    expect(researchQuestionFor("  does it stream?  ")).toBe("does it stream?");
    expect(researchQuestionFor("x".repeat(RESEARCH_QUESTION_MAX + 50))).toHaveLength(RESEARCH_QUESTION_MAX);
  });
});
