// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { engineKnowsFolder } from "../../projects/model/engineProjects";
import type { HarnessId } from "../../sessions/model/session";
import type { OrchestrationProposal, ProposedTask } from "../model/orchestrationPlan";
import { orchEngine, type EngineProposal, type OrchEngine } from "./orchEngine";
import { logOrchestration, proposalLine } from "./orchLog";

/*
 * Planning an orchestration with the engine. THE ONE ORCHESTRATOR IS THE ENGINE'S (the owner, 2026-11-18: "only one
 * orchestration, not 2 duplicate, and better in Inmem"): it writes the planning prompt from the project's memory, with
 * the modules, roles and explanation rules (Inmem `agents/orchestration/plan.rs`), and judges the lead's answer, with
 * one repair; Watchman runs the lead's turns and shows the card. There is no local planner to fall back to: a folder
 * in no project, or an engine that cannot be reached, is said on the card.
 * Used by `app/hooks/useSubmitSession.ts`; the card it makes is started by `engineOrchestrator.ts` `startApproved`.
 */

/**
 * The engine plans for `cwd`, or this says why not, as the card's error: a folder in no project has no memory and no
 * orchestration (the owner, 2026-11-18: a session needs its project's folder).
 */
export async function requireEnginePlanning(cwd: string, knows = engineKnowsFolder): Promise<void> {
  let known: boolean;
  try {
    known = await knows(cwd);
  } catch (reason) {
    throw new Error(
      `The memory engine could not be reached to plan this (${reason instanceof Error ? reason.message : String(reason)}). Start it and try again.`,
    );
  }
  if (!known)
    throw new Error(
      `${cwd} is in no Incord project, so the orchestrator cannot plan for it. Set the folder up as a project first.`,
    );
}

/**
 * One task of the engine's card, as Watchman's card holds it: the engine keeps its own field names (`depends_on`,
 * `model_settings`, Inmem `model.rs` ProposedTask), so each is read by name, never cast.
 */
export function taskFromEngine(value: unknown): ProposedTask {
  const t = (value ?? {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const settings = t.model_settings ?? t.modelSettings;
  const estimate = t.estimate;
  return {
    id: text(t.id),
    title: text(t.title),
    prompt: text(t.prompt),
    harness: text(t.harness) as HarnessId,
    model: text(t.model),
    ...(settings && typeof settings === "object" ? { modelSettings: settings as Record<string, string> } : {}),
    files: list(t.files),
    dependsOn: list(t.depends_on ?? t.dependsOn),
    ...(typeof t.test === "string" && t.test ? { test: t.test } : {}),
    ...(typeof estimate === "number" && Number.isInteger(estimate) && estimate > 0 ? { estimate } : {}),
  };
}

/** Open the engine's card for `draft` and take its planning prompt. */
export async function openEngineProposal(
  draft: OrchestrationProposal,
  request: string,
  engine: OrchEngine = orchEngine,
): Promise<{ proposal: OrchestrationProposal; prompt: string; problems: string[] }> {
  const opened = await engine.propose({
    cwd: draft.cwd,
    lead_session_id: draft.leadId,
    request,
    author: draft.author,
    settings: {
      max_workers: draft.settings.maxWorkers,
      choices: draft.settings.choices,
      // The owner's builder and reader (Settings › Agents › Orchestrator); the engine keeps them only from the catalog.
      ...(draft.settings.roles ? { roles: draft.settings.roles } : {}),
    },
    ...(draft.checkoutCwd ? { checkout_cwd: draft.checkoutCwd } : {}),
    // The Drafting stage: the engine plans documents only (`orchestrationStage.ts`).
    ...(draft.docsOnly ? { docs_only: true } : {}),
  });
  logOrchestration(
    proposalLine({ leadId: draft.leadId, proposalId: opened.proposal_id, author: { harness: draft.author.harness, model: draft.author.model } }),
  );
  return {
    proposal: { ...draft, engine: { proposalId: opened.proposal_id, project: draft.cwd } },
    prompt: opened.prompt,
    problems: opened.problems,
  };
}

/** The engine's card, as Watchman's. */
export function proposalFromEngine(draft: OrchestrationProposal, card: EngineProposal): OrchestrationProposal {
  if (card.status === "ready")
    return {
      ...draft,
      title: card.title ?? draft.title,
      summary: card.summary ?? "",
      explanation: card.explanation || undefined,
      tasks: (card.tasks ?? []).map(taskFromEngine),
      status: "ready",
      error: undefined,
      response: undefined,
    };
  return {
    ...draft,
    status: "invalid",
    response: undefined,
    error:
      card.error ??
      (card.status === "planning"
        ? "The memory engine is still waiting for this proposal."
        : `The memory engine's proposal is ${card.status}.`),
  };
}

/**
 * Hand the lead's answer to the engine; when it asks for its one repair and
 * the turn may go on, run it and hand that in too.
 */
export async function completeEngineProposal(
  draft: OrchestrationProposal,
  response: string,
  repair: (prompt: string) => Promise<string>,
  canRepair: () => boolean,
  engine: OrchEngine = orchEngine,
): Promise<OrchestrationProposal> {
  const link = draft.engine;
  if (!link) throw new Error("This proposal wasn't planned by the memory engine");
  let answer = await engine.respond(link.proposalId, { cwd: link.project, can_repair: canRepair(), text: response });
  if (answer.repair_prompt) {
    answer = canRepair()
      ? await engine.respond(link.proposalId, {
          cwd: link.project,
          can_repair: false,
          text: await repair(answer.repair_prompt),
        })
      : await engine.respond(link.proposalId, {
          cwd: link.project,
          can_repair: false,
          error: "The repair turn was cancelled.",
        });
  }
  return proposalFromEngine(draft, answer.proposal);
}

/** A planning turn that failed: the engine's card ends with that error, not waiting forever. */
export async function failEngineProposal(
  draft: OrchestrationProposal,
  error: string,
  engine: OrchEngine = orchEngine,
): Promise<void> {
  const link = draft.engine;
  if (!link) return;
  await engine.respond(link.proposalId, { cwd: link.project, can_repair: false, error });
}
