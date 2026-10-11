import { readFlag, writeFlag } from "../../settings/model/storageFlags";
import { engineKnowsFolder } from "../../projects/model/engineProjects";
import type { OrchestrationProposal, ProposedTask } from "../model/orchestrationPlan";
import { orchEngine, type EngineProposal, type OrchEngine } from "./orchEngine";

/*
 * Planning an orchestration with the engine (M7). The engine writes the
 * planning prompt from the project's memory and judges the lead's answer,
 * with one repair; Watchman runs the lead's turns and shows the card.
 * Used by App.tsx's turn (`submitSession`); the card it makes is started by
 * `engineOrchestrator.ts` `startApproved`. The local planner it replaces is
 * `orchestrationPlan.ts` with `orchestrationMemory.ts`, still used when the
 * switch is off or the folder is in no Incord project.
 */

/** The setting: let the memory engine run the Orchestrator. Off unless chosen. */
export const ORCHESTRATION_ENGINE_FLAG = "watchman.orchestrationByEngine";

export function orchestrationByEngine(): boolean {
  return readFlag(ORCHESTRATION_ENGINE_FLAG) === true;
}

export function setOrchestrationByEngine(on: boolean) {
  writeFlag(ORCHESTRATION_ENGINE_FLAG, on);
}

/**
 * Whether this plan goes to the engine: the switch is on and the folder is
 * in one of its projects (it plans nothing elsewhere). A failed check plans
 * locally, as before the switch.
 */
export async function plansWithEngine(cwd: string, knows = engineKnowsFolder): Promise<boolean> {
  if (!orchestrationByEngine()) return false;
  return knows(cwd).catch(() => false);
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
    settings: { max_workers: draft.settings.maxWorkers, choices: draft.settings.choices },
    ...(draft.checkoutCwd ? { checkout_cwd: draft.checkoutCwd } : {}),
  });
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
      tasks: (card.tasks ?? []) as ProposedTask[],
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
