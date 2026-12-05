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

/**
 * What a catalog model is worth to the planner, as the engine rates it from its live model table (Inmem
 * `orchestration/model_table.rs` Rating; the owner, 2026-11-23: every task to the cheapest model that can do it). Never set
 * by Watchman: the engine drops any it is sent and gives its own.
 */
export type ModelRating = {
  tier?: string;
  /** The best measured benchmark index (Artificial Analysis Intelligence Index); absent for an unrated model. */
  index?: number;
  /** The effort the best index was measured at. */
  effort?: string;
  /** Every effort the benchmark measured, lowest index first. */
  efforts?: { effort: string; index: number }[];
  /** List price per 1,000,000 tokens, in and out, USD. */
  priceIn?: number;
  priceOut?: number;
  /** `rated` (its own row), `family` (judged by its family's row, `judgedFrom`) or `unrated`. */
  basis: string;
  judgedFrom?: string;
  /** The benchmark marks the model deprecated (it stays while its agent lists it). */
  deprecated?: boolean;
  source?: string;
  date?: string;
};

export type Difficulty = "simple" | "standard" | "hard";

/** The index each difficulty needs (`watchman.model_ratings.bars`), as the engine set them on the card. */
export type DifficultyBars = Record<Difficulty, number>;

/**
 * THE LOWEST MEASURED EFFORT WHOSE INDEX MEETS `bar` (the owner, 2026-11-23: a higher effort spends more tokens), with that
 * index; the best one when no list is known; undefined when the model does not meet the bar. The engine tells the lead the
 * same (`model_table.rs` Rating::effort_for); the card shows it per task.
 */
export function effortFor(rating: ModelRating | undefined, bar: number): { effort?: string; index: number } | undefined {
  if (!rating) return undefined;
  const meeting = (rating.efforts ?? []).filter((m) => m.index >= bar).sort((a, b) => a.index - b.index)[0];
  if (meeting) return { effort: meeting.effort, index: meeting.index };
  return rating.index !== undefined && rating.index >= bar ? { effort: rating.effort, index: rating.index } : undefined;
}

export type OrchestrationChoice = {
  harness: HarnessId;
  model: string;
  name: string;
  /** A role's effort (Settings › Agents › Orchestrator: any level its model offers); none on a catalog entry. */
  effort?: string;
  /** A role's effort as its model's own setting (`{ reasoningEffort: "low" }`), which the engine gives its tasks. */
  modelSettings?: Record<string, string>;
  /** The engine's rating of the model ([`ModelRating`]); absent on a card from before. */
  rating?: ModelRating;
  /**
   * The model's provider is at the edge of its usage limit (`cliFallback.ts` `nearLimit`), as Watchman saw it when the
   * card was asked for: the lead never gives it a task while another model fits (`orchestrationCatalog.ts`).
   */
  nearLimit?: boolean;
};
export type OrchestrationSettings = {
  /** Each difficulty's bar, set by the engine with the choices' ratings; absent on a card from before. */
  bars?: DifficultyBars;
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
  /** Optional provider account override picked on the Proposal Card (e.g. a second Antigravity/Codex/Claude account). */
  providerAccountId?: string;
  files: string[];
  dependsOn: string[];
  /**
   * How this module is tested on its own: the exact commands and the result that proves it done (the owner,
   * 2026-11-17, docs/Watchman Orchestrator design, question 5). The engine requires it of a new plan.
   */
  test?: string;
  /** The lead's estimate of the model use this module needs (question 7: shown in the plan before Go). */
  estimate?: number;
  /** How hard the lead rated the module: its model meets that level's bar (the engine checks it). */
  difficulty?: Difficulty;
};

/**
 * The price of 1,000,000 tokens at three input tokens to one output (the benchmark's own blend, as the engine ranks models
 * by it: `model_table.rs` Rating::blended); undefined without both prices.
 */
export function blendedPrice(rating: ModelRating | undefined): number | undefined {
  if (rating?.priceIn === undefined || rating.priceOut === undefined) return undefined;
  return (3 * rating.priceIn + rating.priceOut) / 4;
}

/**
 * WHAT A MODULE IS ESTIMATED TO COST (the owner, 2026-11-23: the card shows the estimated cost per task and in total): its
 * estimate of tokens at its model's blended list price, in USD; undefined when the module has no estimate or its model no
 * price. An estimate, never a bill: the real split of input and output, and cache reads, change it.
 */
export function taskCost(task: ProposedTask, choices: readonly OrchestrationChoice[]): number | undefined {
  if (task.estimate === undefined) return undefined;
  const choice = choices.find((c) => c.harness === task.harness && c.model === task.model);
  const price = blendedPrice(choice?.rating);
  return price === undefined ? undefined : (task.estimate / 1_000_000) * price;
}

/** The card's estimated cost: the sum of the modules' costs, and how many have none (no estimate, or an unpriced model). */
export function planCost(tasks: readonly ProposedTask[], choices: readonly OrchestrationChoice[]): { total: number; missing: number } {
  return tasks.reduce(
    (acc, task) => {
      const cost = taskCost(task, choices);
      return cost === undefined ? { ...acc, missing: acc.missing + 1 } : { ...acc, total: acc.total + cost };
    },
    { total: 0, missing: 0 },
  );
}

/** A cost as the card shows it: `$0.42`, `$12.30`, `<$0.01`. */
export function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.01) return "<$0.01";
  return `$${usd.toFixed(2)}`;
}

/** A model's rating in a few words for the card: `index 57.3 · $2/$10`, `unrated`. */
export function ratingLabel(rating: ModelRating | undefined): string {
  if (!rating) return "";
  const index = rating.index === undefined ? "unrated" : `index ${rating.index}${rating.basis === "family" ? " (by family)" : ""}`;
  const price = rating.priceIn === undefined || rating.priceOut === undefined ? "" : ` · $${rating.priceIn}/$${rating.priceOut}`;
  return `${index}${price}${rating.deprecated ? " · deprecated" : ""}`;
}

/**
 * The line a task's model shows on the card: its index at the lowest effort that meets the task's bar (the effort it runs
 * at), its price, a deprecated mark, and when its provider is near its usage limit; `""` for a model with no rating.
 */
export function taskModelLine(task: ProposedTask, choice: OrchestrationChoice | undefined, bars: DifficultyBars | undefined): string {
  const rating = choice?.rating;
  if (!rating) return "";
  const bar = task.difficulty && bars ? bars[task.difficulty] : undefined;
  const at = bar === undefined ? undefined : effortFor(rating, bar);
  const index = at
    ? `index ${at.index}${at.effort ? ` at ${at.effort}` : ""}, the lowest effort over the ${task.difficulty} bar of ${bar}`
    : rating.index === undefined
      ? "unrated"
      : `index ${rating.index}${rating.effort ? ` at ${rating.effort}` : ""}`;
  const price = rating.priceIn === undefined || rating.priceOut === undefined ? "" : ` · $${rating.priceIn}/$${rating.priceOut}`;
  return `${index}${price}${rating.deprecated ? " · deprecated" : ""}${choice?.nearLimit ? " · near its usage limit" : ""}`;
}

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
  /**
   * The benchmark scores and prices that changed since the lead last planned, one plain line each (the engine's
   * `rating_changes`): the card says which (the owner, 2026-11-23).
   */
  ratingChanges?: string[];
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
    // The desktop's own mark rides with the choice; a rating is the engine's alone and is never taken from here.
    return {
      harness,
      model: required(item.model, "a model", 256),
      name: required(item.name, "a model name", 256),
      ...(item.nearLimit === true ? { nearLimit: true } : {}),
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

/** Status-block key used while preparing or confirming an orchestration Go card so the line updates in place. */
export const ORCH_CARD_WAIT_STATUS_KEY = "orchestration-card-wait";

const STALE_CARD_WAIT_TEXT = "Waiting for your answer on the card";

function nextCardWaitStatusText(status: OrchestrationProposal["status"]): string | null {
  switch (status) {
    case "ready":
      return "Go card ready — review the plan and press Go to start work.";
    case "starting":
      return "Go confirmed — starting work now…";
    case "approved":
      return "Starting work — orchestration run started.";
    case "invalid":
    case "replaced":
      return null;
    default:
      return null;
  }
}

export function withOrchestrationProposal(session: Session, blockId: string, proposal: OrchestrationProposal): Session {
  const replacementStatus = proposal.status === "planning" ? undefined : nextCardWaitStatusText(proposal.status);
  const nextBlocks: Block[] = [];
  for (const block of session.blocks) {
    if (block.id === blockId) {
      nextBlocks.push({
        ...block,
        text: proposalMarkdown(proposal),
        orchestration: proposal,
        streaming: proposal.status === "planning",
      });
      continue;
    }
    const isStaleCardWait =
      block.role === "system" &&
      (block.statusKey === ORCH_CARD_WAIT_STATUS_KEY || block.text.trim() === STALE_CARD_WAIT_TEXT);
    if (isStaleCardWait && replacementStatus !== undefined) {
      if (replacementStatus) {
        nextBlocks.push({ ...block, statusKey: ORCH_CARD_WAIT_STATUS_KEY, text: replacementStatus });
      }
      continue;
    }
    nextBlocks.push(block);
  }
  return {
    ...session,
    blocks: nextBlocks,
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
