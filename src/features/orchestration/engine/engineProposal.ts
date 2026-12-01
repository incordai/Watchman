// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { engineKnowsFolder, registerEngineProject } from "../../projects/model/engineProjects";
import { ensureOnce } from "../../projects/model/projectRepository";
import { looksLikeProject } from "../../projects/model/recents";
import { folderKind } from "../../projects/model/startNotice";
import type { HarnessId } from "../../sessions/model/session";
import type {
  Difficulty,
  ModelRating,
  OrchestrationChoice,
  OrchestrationProposal,
  OrchestrationSettings,
  ProposedTask,
} from "../model/orchestrationPlan";
import { orchEngine, type EngineProposal, type EngineRatedSettings, type OrchEngine } from "./orchEngine";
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
export async function requireEnginePlanning(
  cwd: string,
  knows = engineKnowsFolder,
  register: (folder: string) => Promise<unknown> = registerEngineProject,
  ensureRepo: (folder: string) => Promise<unknown> = async (folder) => {
    const kind = await folderKind(folder);
    if (kind?.kind === "existing") {
      await ensureOnce(folder).catch(() => undefined);
    }
  },
): Promise<void> {
  let known: boolean;
  try {
    known = await knows(cwd);
  } catch (reason) {
    throw new Error(
      `The memory engine could not be reached to plan this (${reason instanceof Error ? reason.message : String(reason)}). Start it and try again.`,
    );
  }
  if (!known && knows === engineKnowsFolder && looksLikeProject(cwd)) {
    try {
      await register(cwd);
      await ensureRepo(cwd);
      known = await knows(cwd);
    } catch {
      // Fall through to the explicit message below if registration is refused (e.g. Desktop/Downloads).
    }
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
    ...(DIFFICULTIES.includes(t.difficulty as Difficulty) ? { difficulty: t.difficulty as Difficulty } : {}),
  };
}

const DIFFICULTIES: readonly Difficulty[] = ["simple", "standard", "hard"];

/** A rating as the engine sends it (`model_table.rs` Rating, camel case), read field by field; undefined for none. */
function ratingFrom(value: unknown): ModelRating | undefined {
  if (!value || typeof value !== "object") return undefined;
  const r = value as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const out: ModelRating = { basis: text(r.basis) ?? "unrated" };
  for (const [key, value] of [
    ["tier", text(r.tier)],
    ["index", num(r.index)],
    ["effort", text(r.effort)],
    ["priceIn", num(r.priceIn)],
    ["priceOut", num(r.priceOut)],
    ["judgedFrom", text(r.judgedFrom)],
    ["source", text(r.source)],
    ["date", text(r.date)],
  ] as const) {
    if (value !== undefined) (out as Record<string, unknown>)[key] = value;
  }
  // Every effort the benchmark measured, and its deprecated mark.
  const efforts = (Array.isArray(r.efforts) ? r.efforts : [])
    .map((m) => (m && typeof m === "object" ? (m as Record<string, unknown>) : {}))
    .map((m) => ({ effort: typeof m.effort === "string" ? m.effort : "", index: num(m.index) }))
    .filter((m): m is { effort: string; index: number } => m.index !== undefined);
  if (efforts.length) out.efforts = efforts;
  if (r.deprecated === true) out.deprecated = true;
  return out;
}

/**
 * THE CARD'S CATALOG AS THE ENGINE RATED IT (the owner, 2026-11-23: every task to the cheapest model that can do it): each of
 * `settings`' choices and roles takes the rating the engine gave the same harness and model, and the card takes the engine's
 * bars. Watchman's own fields (names, roles' effort, the near-limit mark) stay as they were. A choice the engine rated not
 * keeps none; with no engine settings (an older engine) the settings are returned as they were.
 */
export function ratedSettings(settings: OrchestrationSettings, engine: EngineRatedSettings | undefined): OrchestrationSettings {
  if (!engine) return settings;
  const rated = (engine.choices ?? []).filter((c): c is Record<string, unknown> => !!c && typeof c === "object");
  const rate = (choice: OrchestrationChoice): OrchestrationChoice => {
    const found = rated.find((c) => c.harness === choice.harness && c.model === choice.model);
    const rating = ratingFrom(found?.rating);
    const { rating: _old, ...rest } = choice;
    return rating ? { ...rest, rating } : rest;
  };
  const bars = engine.bars;
  const roles = settings.roles
    ? Object.fromEntries(Object.entries(settings.roles).map(([role, choice]) => [role, choice ? rate(choice) : choice]))
    : undefined;
  return {
    ...settings,
    choices: settings.choices.map(rate),
    ...(roles ? { roles } : {}),
    ...(bars && typeof bars.simple === "number" && typeof bars.standard === "number" && typeof bars.hard === "number"
      ? { bars: { simple: bars.simple, standard: bars.standard, hard: bars.hard } }
      : {}),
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
  const changes = opened.rating_changes?.filter((line) => typeof line === "string" && line) ?? [];
  return {
    proposal: {
      ...draft,
      // The catalog as the engine rated it, and what changed in the model table since the last plan.
      settings: ratedSettings(draft.settings, opened.settings),
      ...(changes.length ? { ratingChanges: changes } : {}),
      engine: { proposalId: opened.proposal_id, project: draft.cwd },
    },
    prompt: opened.prompt,
    problems: opened.problems,
  };
}

/** The engine's card, as Watchman's. */
export function proposalFromEngine(
  draft: OrchestrationProposal,
  card: EngineProposal,
  rawResponse?: string,
): OrchestrationProposal {
  if (card.status === "ready")
    return {
      ...draft,
      settings: ratedSettings(draft.settings, card.settings),
      ...(card.rating_changes?.length ? { ratingChanges: card.rating_changes } : {}),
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
    response: rawResponse?.trim() || card.response_tail || undefined,
    error:
      card.error ??
      (card.status === "planning"
        ? "The memory engine is still waiting for this proposal."
        : `The memory engine's proposal is ${card.status}.`),
  };
}

const MAX_PROPOSAL_REPAIRS = 3;

/**
 * Hand the lead's answer to the engine; when it asks for a guided repair and
 * the turn may go on, keep guiding it up to `MAX_PROPOSAL_REPAIRS` rounds
 * instead of stopping after a single validation hiccup.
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
  let finalText = response;
  let answer = await engine.respond(link.proposalId, { cwd: link.project, can_repair: canRepair(), text: response });
  let attempts = 0;
  while (answer.repair_prompt && attempts < MAX_PROPOSAL_REPAIRS) {
    if (canRepair()) {
      attempts += 1;
      finalText = await repair(answer.repair_prompt);
      answer = await engine.respond(link.proposalId, {
        cwd: link.project,
        can_repair: attempts < MAX_PROPOSAL_REPAIRS && canRepair(),
        text: finalText,
      });
    } else {
      answer = await engine.respond(link.proposalId, {
        cwd: link.project,
        can_repair: false,
        error: "The repair turn was cancelled.",
      });
      break;
    }
  }
  return proposalFromEngine(draft, answer.proposal, finalText);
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
