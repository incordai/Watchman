// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { HARNESSES, type Block, type HarnessId, type Session } from "../../sessions/model/session";

/*
 * The orchestration CARD as Watchman shows it: its types, the worker settings it offers, and how it sits in a session.
 * The plan itself (the planning prompt, the modules, roles and explanation rules, and judging the lead's answer) is the
 * engine's, the one orchestrator (the owner, 2026-11-18: one orchestration, in Inmem; Inmem `agents/orchestration/
 * plan.rs`), reached through `engine/engineProposal.ts`. Watchman's own planner was removed that day.
 */

export type OrchestrationChoice = {
  harness: HarnessId;
  model: string;
  name: string;
  /** A role's effort (Settings › Agents › Orchestrator: any level its model offers); none on a catalog entry. */
  effort?: string;
  /** A role's effort as its model's own setting (`{ reasoningEffort: "low" }`), which the engine gives its tasks. */
  modelSettings?: Record<string, string>;
};
export type OrchestrationSettings = {
  choices: OrchestrationChoice[];
  /**
   * The owner's orchestrator roles (Settings › Agents › Orchestrator, `orchestratorRoles.ts`), each an exact entry of
   * `choices`: the builder takes the tasks by default, the reader the tasks that only read code. Sent to the engine with
   * the card (`engineProposal.ts` openEngineProposal). Absent for a role no listed model matches.
   */
  roles?: Partial<Record<"builder" | "reader", OrchestrationChoice>>;
  maxWorkers: number;
  /**
   * The owner's sub-agent limit when the card was made (`subagents.max_running`, Settings › Agents;
   * `features/settings/model/subagentLimit.ts`): the card offers no more workers than this. Absent on
   * a card from before it, which offers up to [`MAX_WORKERS`].
   */
  workerLimit?: number;
};

/**
 * The most workers any run may have: the engine's sub-agent maximum (engine `agents/subagent_limit.rs`, 3). The
 * owner's own setting (2 by default) is the run's real limit.
 */
export const MAX_WORKERS = 3;
export type ProposedTask = {
  id: string;
  title: string;
  prompt: string;
  harness: HarnessId;
  model: string;
  modelSettings?: Record<string, string>;
  files: string[];
  dependsOn: string[];
  /**
   * How this module is tested on its own: the exact commands and the result that proves it done (the owner,
   * 2026-11-17, docs/Watchman Orchestrator design, question 5). The engine requires it of a new plan.
   */
  test?: string;
  /** The lead's estimate of the model use this module needs (question 7: shown in the plan before Go). */
  estimate?: number;
};

/**
 * The plan's estimate for the card's header (the owner's question 7: the estimates are shown before Go): the sum of
 * the modules' estimates, and how many modules gave none, so a partial sum is never read as the whole. Read by
 * `ui/OrchestrationPreview.tsx`.
 */
export function planEstimate(tasks: readonly ProposedTask[]): { total: number; missing: number } {
  return tasks.reduce(
    (acc, task) => (task.estimate === undefined ? { ...acc, missing: acc.missing + 1 } : { ...acc, total: acc.total + task.estimate }),
    { total: 0, missing: 0 },
  );
}

/** An estimate as the card shows it: `850`, `40k`, `1.2M`. */
export function formatEstimate(units: number): string {
  if (units >= 1_000_000) return `${Number((units / 1_000_000).toFixed(1))}M`;
  if (units >= 1_000) return `${Math.round(units / 1_000)}k`;
  return String(units);
}
export type OrchestrationProposal = {
  version: 1;
  leadId: string;
  /** Project identity retained for history and proposal ownership. */
  cwd: string;
  /** Concrete checkout inspected while preparing this proposal. */
  checkoutCwd?: string;
  request: string;
  author: OrchestrationChoice;
  settings: OrchestrationSettings;
  /** `replaced`: the owner pressed Research more on it, so a new card took its place ([`replacedByResearch`]). */
  status: "planning" | "ready" | "invalid" | "starting" | "approved" | "replaced";
  title: string;
  summary: string;
  /**
   * The plan in plain words for the owner, shown on the card above the tasks (the owner, 2026-11-17:
   * the lead explains the plan before it is confirmed). Absent from a lead that gave none.
   */
  explanation?: string;
  tasks: ProposedTask[];
  /**
   * A documents-only card (the Drafting stage, `orchestrationStage.ts`): every task writes a project document, none
   * touches code, and the run ends after them without building a milestone. The engine plans it that way and refuses
   * a card that does not follow it (`plan.rs` `docs_only_violation`).
   */
  docsOnly?: boolean;
  error?: string;
  /** The last of an invalid card's answer, shown with its error. */
  response?: string;
  /**
   * Set when the engine plans this card (`engine/engineProposal.ts`): its
   * proposal, and the folder that names the project on each call.
   */
  engine?: { proposalId: string; project: string };
};

function required(value: unknown, label: string, max = 30_000): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(`Provide ${label}`);
  return value.trim();
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an assignment object");
  return value as Record<string, unknown>;
}

/** The worker settings a card offers: the catalog, the owner's limit and roles (`orchestrationCatalog.ts`). */
export function validateOrchestrationSettings(value: unknown): OrchestrationSettings {
  const input = record(value);
  const limited = input.workerLimit !== undefined;
  if (limited && (!Number.isInteger(input.workerLimit) || Number(input.workerLimit) < 1 || Number(input.workerLimit) > MAX_WORKERS))
    throw new Error(`The worker limit must be 1 to ${MAX_WORKERS}`);
  const most = limited ? Number(input.workerLimit) : MAX_WORKERS;
  if (!Number.isInteger(input.maxWorkers) || Number(input.maxWorkers) < 1 || Number(input.maxWorkers) > most)
    throw new Error(`Choose 1 to ${most} parallel workers`);
  if (!Array.isArray(input.choices) || !input.choices.length || input.choices.length > 4096)
    throw new Error("No worker models are available, or the model catalog is too large. Check your connected harnesses.");
  const choices = input.choices.map((value) => {
    const item = record(value);
    const harness = required(item.harness, "a harness", 32) as HarnessId;
    if (!HARNESSES.includes(harness)) throw new Error("Unknown worker harness");
    return {
      harness,
      model: required(item.model, "a model", 256),
      name: required(item.name, "a model name", 256),
    };
  });
  const unique = choices.filter(
    (choice, index) =>
      choices.findIndex((entry) => entry.harness === choice.harness && entry.model === choice.model) === index,
  );
  // A role is kept only when it is one of the choices: the lead may assign exact catalog pairs only.
  const roles: NonNullable<OrchestrationSettings["roles"]> = {};
  const objectOr = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  for (const role of ["builder", "reader"] as const) {
    const given = objectOr(objectOr(input.roles)[role]);
    const found = unique.find((choice) => choice.harness === given.harness && choice.model === given.model);
    // The role's effort rides with it (the owner, 2026-11-19), as a word and as its model's own setting; each a short
    // plain word, as the engine keeps them (Inmem `plan.rs` role_model_settings).
    const word = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,32}$/.test(value);
    const effort = word(given.effort) ? given.effort : "";
    const settings = Object.fromEntries(
      Object.entries(objectOr(given.modelSettings)).filter((entry): entry is [string, string] => word(entry[0]) && word(entry[1])),
    );
    if (found) {
      roles[role] = {
        ...found,
        ...(effort ? { effort } : {}),
        ...(Object.keys(settings).length ? { modelSettings: settings } : {}),
      };
    }
  }
  return {
    maxWorkers: Number(input.maxWorkers),
    ...(limited ? { workerLimit: most } : {}),
    choices: unique,
    ...(Object.keys(roles).length ? { roles } : {}),
  };
}

/**
 * A card the planning turn could not finish: the provider failed, or the engine could not plan (a folder in no
 * project, an engine that cannot be reached), with the reason as its error and the end of the lead's answer. Read by
 * `app/hooks/useSubmitSession.ts`.
 */
export function failedProposal(draft: OrchestrationProposal, error: string, response = ""): OrchestrationProposal {
  return { ...draft, status: "invalid", error, ...(response ? { response: response.slice(-200_000) } : {}) };
}

/** What the lead hears when the owner presses Talk more on its card. */
export const TALK_MORE_PROMPT =
  "The owner read your orchestration card and pressed Talk more: they want to talk it over before anything starts. Explain the plan in plain words, ask what they would change, and answer their questions. Do not start workers, invoke the Watchman control CLI, or edit files. The card stays as it is until they press Go; if the plan should change, say how, and they will ask for a new card.";

/**
 * The card the owner pressed Research more on, closed: the new card the lead gives takes its place,
 * and only that one can be started. `null` for a card that is not ready, which Research more never closes.
 */
export function replacedByResearch(card: OrchestrationProposal): OrchestrationProposal | null {
  return card.status === "ready" ? { ...card, status: "replaced" } : null;
}

/**
 * What the engine's planning prompt is followed by when the owner pressed Research more on `previous`: research what
 * the plan depends on or is unsure about, say what was found, then give an updated card.
 */
export function researchMoreNote(previous: OrchestrationProposal): string {
  const card = {
    title: previous.title,
    explanation: previous.explanation ?? previous.summary,
    tasks: previous.tasks.map(({ id, title, files, dependsOn }) => ({ id, title, files, dependsOn })),
  };
  return `The owner read your last card and pressed Research more before starting. Research what the plan depends on or is unsure about (the code, the project's memory, the docs and the roadmap), say in plain words in "explanation" what you found and what changed, then give the updated card.\n<previous_card>\n${JSON.stringify(card)}\n</previous_card>`;
}

export function proposalMarkdown(proposal: OrchestrationProposal): string {
  return [
    `# ${proposal.title}`,
    proposal.summary,
    ...proposal.tasks.map(
      (task) =>
        `## ${task.title}\n${task.harness} · ${proposal.settings.choices.find((choice) => choice.harness === task.harness && choice.model === task.model)?.name ?? task.model}\n${task.prompt}\nFiles: ${task.files.join(", ")}\nDepends on: ${task.dependsOn.join(", ") || "None"}`,
    ),
  ].join("\n\n");
}

export function withOrchestrationProposal(session: Session, blockId: string, proposal: OrchestrationProposal): Session {
  return {
    ...session,
    blocks: session.blocks.map((block) =>
      block.id === blockId
        ? { ...block, text: proposalMarkdown(proposal), orchestration: proposal, streaming: proposal.status === "planning" }
        : block,
    ),
  };
}

export function proposalBlock(id: string, proposal: OrchestrationProposal): Block {
  return { id, role: "plan", text: proposalMarkdown(proposal), orchestration: proposal, streaming: true };
}

/** A reload must never turn a half-generated card into an executable plan. */
export function restoreOrchestrationProposal(value: OrchestrationProposal): OrchestrationProposal {
  if (value.status === "planning")
    return { ...value, status: "invalid", error: "Planning was interrupted. Generate the assignments again." };
  if (value.status === "starting") return { ...value, status: "ready" };
  return value;
}
