// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * THE ORCHESTRATOR'S STAGES AS SEPARATE JOBS (the owner, 2026-11-21): inside Orchestrator mode the owner may pick ONE
 * stage for a message instead of the whole loop. No pick is Full, the one job (plan, Go, build); a picked stage does
 * exactly its job and stops. Nothing here is a second implementation: each stage reaches the piece that already does
 * that job.
 *
 *   Full      the whole flow, as before (`useSubmitSession.ts` orchestrate: the engine plans, the owner presses Go).
 *   Planning  the PRD with the owner: the PROXY researches with its tools (real pages, sources with proof) and drafts
 *             the product document and roadmap, asking the owner one question at a time (engine `proxy_prd.rs`
 *             `answer_prd`, reached as the proxy's belief conversation, `ownerConsole.ts` `postToProxy` kind "prd").
 *   Research  the proxy as the research agent (`proxyResearch.ts`, engine `proxy_research.rs`): sources compared by
 *             quality, every one kept with its address and quoted proof, filed in the project's memory.
 *   Drafting  the orchestrator's own card, DOCUMENTS ONLY: every task writes a project document, none touches code, and
 *             the run ends after them without building a milestone (engine `plan.rs` `docs_only_violation`,
 *             `text.rs` `DOCS_ONLY_FINISH`).
 *
 * Called by `sessions/ui/Composer.tsx` (the choice), `app/hooks/useSubmitSession.ts` (the routing) and
 * `app/hooks/stageJobs.ts` (Planning and Research). A stage is chosen for one message: the composer returns to Full.
 */

export const STAGE_JOBS = ["planning", "research", "drafting"] as const;
export type StageJob = (typeof STAGE_JOBS)[number];
export type OrchestrationStage = "full" | StageJob;

export const isStageJob = (value: unknown): value is StageJob =>
  typeof value === "string" && (STAGE_JOBS as readonly string[]).includes(value);

export const STAGE_LABEL: Record<OrchestrationStage, string> = {
  full: "Full",
  planning: "Planning (PRD)",
  research: "Research",
  drafting: "Drafting (documents)",
};

/** The word the pill shows beside "Orchestrator". */
export const STAGE_PILL: Record<StageJob, string> = {
  planning: "Planning",
  research: "Research",
  drafting: "Drafting",
};

export const STAGE_DESCRIPTION: Record<OrchestrationStage, string> = {
  full: "Plan, you press Go, then build",
  planning: "The proxy researches and plans the PRD with you, then stops",
  research: "The proxy compares sources and keeps each with its proof, then stops",
  drafting: "Writes the project documents only, no code, then stops",
};

/**
 * The message the PRD stage sends the proxy. It opens with "Research first": the engine researches a PRD message only
 * when its words ask (`proxy_prd.rs` `wants_research`), and the Planning stage always does, whatever the owner typed
 * after it (the engine tests the same words, `the_planning_stage_messages_always_ask_for_research`).
 */
export const planningMessage = (text: string): string =>
  `Research first (read real sources, with proof), then plan the PRD with me: ${text.trim()}`;

/**
 * What the orchestrator is asked for a Drafting job: documents and nothing else. The engine holds it too: the card is
 * refused when any task owns code (`docs_only`), and the run ends without building.
 */
export const draftingRequest = (text: string): string =>
  `Draft the project's documents with the orchestrator, DOCUMENTS ONLY: ${text.trim()}\n` +
  "One task per document (files under docs/, or Markdown files), each with the files it owns and how to check it is complete. " +
  "No task writes code, tests or configuration, and nothing builds the project or a roadmap milestone.";

/** The longest question the proxy's research takes (the engine's own limit). */
export const RESEARCH_QUESTION_MAX = 1000;

export const researchQuestionFor = (text: string): string => text.trim().slice(0, RESEARCH_QUESTION_MAX);
