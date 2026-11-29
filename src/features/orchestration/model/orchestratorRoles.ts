// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
import { watchman } from "../../../../src-tauri/memory-engine.json";
import { cleanEffort, cleanModel, tierModel } from "../../providers/model/subagentPrefs";
import type { HarnessId } from "../../sessions/model/session";
import { activeCli } from "../../providers/model/activeCli";
import { apiLevelModel, incodeRunsOn, levelEffort, routeOf, type ModelLevel } from "../../providers/model/apiServiceTiers";
import { incodeEffortLevels } from "../../../integrations/harness/core/backgroundEffort";
import { INCODE_DRIVES, incodeModelValue } from "../../providers/model/incodeFollow";
import { modelsFor } from "../../sessions/model/models";
import { resolveSpecModel } from "../../../integrations/harness/core/modelNewest";

/*
 * The orchestrator's roles and the model each runs on (the owner, 2026-11-17, docs/Watchman Orchestrator design,
 * question 1: an Orchestrator settings page; Watchman reads which agents the owner has and fills a default model per
 * role, and the owner can change any of it).
 *   - planner: writes the documents, splits the roadmap into modules, and cross-checks the finished work;
 *   - builder: builds one module, start to end;
 *   - reader: reads parts of the code for the planner (cheap and fast).
 * The defaults are `memory-engine.json` `watchman.orchestrator_roles` (no model is named in code: Claude's family alias
 * or `newest:<family>`, resolved against the agent's live model list by `tierModel`). With several agents installed,
 * each role takes the first agent of its `prefer` list the owner has. The owner's own choice is kept on this machine
 * (localStorage), as the sub-agent choices are (`providers/model/subagentPrefs.ts`), and always wins while its agent
 * is still installed.
 * Read by the Orchestrator settings section (`settings/ui/OrchestratorRolesSettings.tsx`) and the card's settings
 * (`orchestrationCatalog.ts`), which send the builder and reader to the engine's planner (Inmem `plan.rs` roles_rule).
 *
 * ONE SETUP PER LEAD (the owner, 2026-11-19: "each of the three CLIs has its own setup, so it knows which model to use
 * when it hands work to Codex or agy"): the roles are kept for each agent that can lead — Claude Code, Codex,
 * Antigravity — and an orchestration uses the setup of the agent its lead runs on. Its planner IS the lead, so it runs
 * on the lead's own agent; its builder and reader may run on any company's agent. A lead with nothing chosen starts
 * from its own agent's row of the config (`roleDefaultFor(role, lead)`). The single setup kept before (no lead) still
 * stands for a lead that has none of its own.
 */

export type OrchestratorRole = "planner" | "builder" | "reader";
export const ORCHESTRATOR_ROLES: readonly OrchestratorRole[] = ["planner", "builder", "reader"];

/**
 * One role's agent, model and effort. `model` or `effort` empty: the agent's own default. The effort is any level the
 * chosen model offers (the owner, 2026-11-19: every effort each CLI has, read from the model's own effort setting,
 * `models.ts` modelEffortSetting, as the sub-agent settings do).
 */
export type RoleChoice = { harness: HarnessId; model: string; effort: string };

/** One lead's roles as the owner chose them; a role left out is the default. */
type LeadRoles = Partial<Record<OrchestratorRole, RoleChoice>>;

/**
 * One role's row. `fallback` is the model to use when `model` (a `newest:<family>`) finds nothing in the agent's live list,
 * with no effort (the owner, 2026-11-23: Copilot's own named models first, its Auto only when the account lists none, and
 * Auto takes no effort).
 */
type ConfigRow = { model?: unknown; effort?: unknown; fallback?: unknown };
type RolesConfig = {
  prefer: Record<OrchestratorRole, readonly string[]>;
} & Partial<Record<string, Partial<Record<OrchestratorRole, ConfigRow>>>>;

const config = watchman.orchestrator_roles as unknown as RolesConfig;

/**
 * The default for `role` among the `installed` agents: the first agent of the role's `prefer` list that is installed
 * and has a row for the role, with its model resolved to that agent's newest of the family. Null when none fits.
 */
export function defaultRoleChoice(role: OrchestratorRole, installed: readonly HarnessId[]): RoleChoice | null {
  for (const name of config.prefer[role] ?? []) {
    const harness = name as HarnessId;
    if (!installed.includes(harness)) continue;
    const choice = roleDefaultFor(role, harness);
    if (choice) return choice;
  }
  return null;
}

/** The agents a role can run on: those the config names for it, in its `prefer` order. */
export function roleAgents(role: OrchestratorRole): HarnessId[] {
  return (config.prefer[role] ?? []).filter((name) => Boolean(config[name]?.[role])).map((name) => name as HarnessId);
}

/** The level each role takes on an API service (`memory-engine.json` `model_tiers`; the owner's table, 2026-11-27). */
const ROLE_LEVEL: Record<OrchestratorRole, ModelLevel> = { planner: "auditor", builder: "coder", reader: "reader" };

/**
 * `role` on Incode, where Incode runs now (`apiServiceTiers.ts` incodeRunsOn; the owner, 2026-11-27: on the Anthropic
 * API every role said Opus): on an API service, that service's tier for the role; on a CLI it follows, that CLI's own row,
 * as Incode's model value. The Incode row's effort either way. Null when neither names a model.
 */
function incodeRoleDefault(role: OrchestratorRole, effort: string, sessionModel: string | null = null): RoleChoice | null {
  const native = sessionModel?.startsWith("incode:") ? sessionModel.slice("incode:".length) : (sessionModel ?? "");
  const sessionRoute = routeOf(native);
  const drivenValues = Object.values(INCODE_DRIVES) as string[];
  if (sessionRoute && !drivenValues.includes(sessionRoute)) {
    const model = apiLevelModel(sessionRoute, ROLE_LEVEL[role], native) || native;
    const level = levelEffort(ROLE_LEVEL[role], incodeEffortLevels());
    return { harness: "incode", model, effort: level || effort };
  }
  const on = incodeRunsOn();
  if (!on) return null;
  if (!on.cli) {
    const model = apiLevelModel(on.route, ROLE_LEVEL[role], on.picked);
    // The level's reasoning on Incode's own levels (the table's `efforts`: the planner the highest, the reader low).
    const level = levelEffort(ROLE_LEVEL[role], incodeEffortLevels());
    return model ? { harness: "incode", model, effort: level || effort } : null;
  }
  const row = config[on.cli]?.[role];
  const listed = row ? resolveSpecModel(on.cli, cleanModel(row.model), modelsFor(on.cli)) : null;
  const value = listed ? incodeModelValue(on.cli, listed.nativeId ?? listed.id) : null;
  if (!value) return null;
  // The model as Incode lists it, when it does; its own value otherwise (Incode resolves it when it runs).
  const incode = modelsFor("incode").find((model) => model.nativeId === value);
  return { harness: "incode", model: incode?.nativeId ?? value, effort: cleanEffort(row?.effort) || effort };
}

/** `role`'s default on `harness` (when the owner picks that agent for it), or null where the config has none. */
export function roleDefaultFor(role: OrchestratorRole, harness: HarnessId, sessionModel: string | null = null): RoleChoice | null {
  const row = config[harness]?.[role];
  if (!row) return null;
  if (harness === "incode") {
    const own = incodeRoleDefault(role, cleanEffort(row.effort), sessionModel);
    if (own) return own;
  }
  const model = tierModel(harness, row.model);
  // The family is not in the live list (Copilot on a free account): the row's fallback, at no effort of its own.
  const fallback = cleanModel(row.fallback);
  if (!model && fallback) return { harness, model: fallback, effort: "" };
  return { harness, model, effort: cleanEffort(row.effort) };
}

const KEY = "watchman.orchestratorRoles";
const CHANGE_EVENT = "watchman:orchestratorroleschange";

/**
 * What is kept: each lead's roles, the single setup kept before there was one per lead (`shared`), and the lead whose
 * setup Settings shows (`lead`; the owner, 2026-11-19: the page went back to Claude's setup each time it opened, so the
 * Codex and Antigravity setups he had saved looked lost).
 */
type Saved = { byLead: Partial<Record<HarnessId, LeadRoles>>; shared: LeadRoles; lead?: HarnessId };

/** One kept setup's roles, each read as far as it is valid. */
function readRoles(value: unknown): LeadRoles {
  const out: LeadRoles = {};
  if (!value || typeof value !== "object") return out;
  for (const role of ORCHESTRATOR_ROLES) {
    const row = (value as Record<string, unknown>)[role];
    if (!row || typeof row !== "object") continue;
    const { harness, model, effort } = row as Record<string, unknown>;
    if (typeof harness !== "string" || !harness) continue;
    out[role] = { harness: harness as HarnessId, model: cleanModel(model), effort: cleanEffort(effort) };
  }
  return out;
}

function readSaved(): Saved {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object") return { byLead: {}, shared: {} };
    const record = parsed as Record<string, unknown>;
    // Written before there was one setup per lead: its roles stand for every lead with none of its own.
    if (!("byLead" in record)) return { byLead: {}, shared: readRoles(record) };
    const byLead: Saved["byLead"] = {};
    const leads = record.byLead && typeof record.byLead === "object" ? (record.byLead as Record<string, unknown>) : {};
    for (const [lead, roles] of Object.entries(leads)) byLead[lead as HarnessId] = readRoles(roles);
    const lead = typeof record.lead === "string" && record.lead ? (record.lead as HarnessId) : undefined;
    return { byLead, shared: readRoles(record.shared), ...(lead ? { lead } : {}) };
  } catch {
    // No storage (a private window), or a value another version wrote: the defaults stand.
    return { byLead: {}, shared: {} };
  }
}

/** The agents that can lead an orchestration, among `installed`: those the config gives a planner. */
export function leadAgents(installed: readonly HarnessId[]): HarnessId[] {
  return roleAgents("planner").filter((harness) => installed.includes(harness));
}

/**
 * `role`'s default for an orchestration led by `lead`: the lead's own agent's row (its planner always runs there), else
 * the first preferred agent installed ([`defaultRoleChoice`]). With no lead, the preferred order alone.
 */
export function leadDefault(
  role: OrchestratorRole,
  installed: readonly HarnessId[],
  lead: HarnessId | null = null,
  sessionModel: string | null = null,
): RoleChoice | null {
  // With no lead given, the ACTIVE CLI (the last the owner picked in a composer) leads (the owner, 2026-11-22): the roles start
  // from its own row of the config, as for any lead, rather than from the first agent of each role's `prefer` list.
  lead ??= activeCli();
  if (lead && installed.includes(lead)) {
    const own = roleDefaultFor(role, lead, sessionModel);
    if (own) return own;
    if (role === "planner") return null;
  }
  return defaultRoleChoice(role, installed);
}

/**
 * The model `role` runs on in an orchestration led by `lead`: that lead's own choice while its agent is still
 * `installed`, else the choice kept before there was one per lead, else the default ([`leadDefault`]). The planner is
 * the lead, so a planner on another agent than the lead is not taken. Null when no installed agent can take the role.
 */
export function roleChoice(
  role: OrchestratorRole,
  installed: readonly HarnessId[],
  lead: HarnessId | null = null,
  sessionModel: string | null = null,
): RoleChoice | null {
  const saved = readSaved();
  const usable = (choice: RoleChoice | undefined) =>
    choice && installed.includes(choice.harness) && (role !== "planner" || !lead || choice.harness === lead) ? choice : null;
  return usable(lead ? saved.byLead[lead]?.[role] : undefined) ?? usable(saved.shared[role]) ?? leadDefault(role, installed, lead, sessionModel);
}

/** Every role's model for an orchestration led by `lead` ([`roleChoice`]). */
export function roleChoices(
  installed: readonly HarnessId[],
  lead: HarnessId | null = null,
  sessionModel: string | null = null,
): Record<OrchestratorRole, RoleChoice | null> {
  return {
    planner: roleChoice("planner", installed, lead, sessionModel),
    builder: roleChoice("builder", installed, lead, sessionModel),
    reader: roleChoice("reader", installed, lead, sessionModel),
  };
}

/**
 * The lead's agent and model when the owner turns the orchestrator on in a new conversation on `lead`: that lead's
 * planner role (the owner, 2026-11-17, docs/Watchman Orchestrator design, question 1: the planner plans and checks).
 * The role keeps the id the agent's CLI takes; the composer's picker takes the catalog's id, so the model is matched
 * on either. Null when no installed agent can plan or its catalog lists no such model. Read by `sessions/ui/Composer.tsx`.
 */
export function plannerPick(
  installed: readonly HarnessId[],
  catalog: (harness: HarnessId) => readonly { id: string; nativeId?: string }[],
  lead: HarnessId | null = null,
): { harness: HarnessId; model: string } | null {
  const planner = roleChoice("planner", installed, lead);
  if (!planner?.model) return null;
  const model = catalog(planner.harness).find((entry) => entry.id === planner.model || entry.nativeId === planner.model);
  return model ? { harness: planner.harness, model: model.id } : null;
}

/**
 * What the composer switches to when the owner turns the orchestrator on, given the lead's planner `pick` and the
 * conversation's `current` agent and model; null to leave it. A new conversation takes the planner's agent and model.
 * One that has begun keeps its agent (switching it would hand the conversation over) but takes the planner's model on
 * that agent (the live test, 2026-11-18: the orchestrator turned on in a conversation begun on Sonnet left the whole
 * project led on Sonnet, not Opus). Read by `sessions/ui/Composer.tsx`.
 */
export function leadSwitch(
  pick: { harness: HarnessId; model: string } | null,
  current: { harness: HarnessId; model: string },
  newConversation: boolean,
): { harness: HarnessId; model: string } | null {
  if (!pick) return null;
  if (newConversation) return pick.harness !== current.harness || pick.model !== current.model ? pick : null;
  return pick.harness === current.harness && pick.model !== current.model ? { harness: current.harness, model: pick.model } : null;
}

/** Keep the owner's choice for `role` in `lead`'s setup (`null` lead: the single setup); `null` goes back to the default. */
export function saveRoleChoice(lead: HarnessId | null, role: OrchestratorRole, choice: RoleChoice | null): void {
  const saved = readSaved();
  const roles: LeadRoles = lead ? { ...(saved.byLead[lead] ?? {}) } : { ...saved.shared };
  if (choice) {
    roles[role] = { harness: choice.harness, model: cleanModel(choice.model), effort: cleanEffort(choice.effort) };
  } else {
    delete roles[role];
  }
  if (lead) saved.byLead[lead] = roles;
  else saved.shared = roles;
  writeSaved(saved);
}

function writeSaved(saved: Saved): void {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(saved));
  } catch {
    // No storage: the choice lasts until the page closes, through the event below.
  }
  globalThis.dispatchEvent?.(new Event(CHANGE_EVENT));
}

/**
 * The lead whose setup Settings shows: the one the owner last picked while it can still lead (`leads`), else the first.
 * Null when none can. Read by `settings/ui/OrchestratorRolesSettings.tsx`.
 */
export function shownLead(leads: readonly HarnessId[]): HarnessId | null {
  const kept = readSaved().lead;
  return kept && leads.includes(kept) ? kept : (leads[0] ?? null);
}

/** Keep `lead` as the lead whose setup Settings shows ([`shownLead`]). */
export function saveShownLead(lead: HarnessId): void {
  writeSaved({ ...readSaved(), lead });
}

let version = 0;
function subscribe(onChange: () => void): () => void {
  const bump = () => {
    version += 1;
    onChange();
  };
  globalThis.addEventListener?.(CHANGE_EVENT, bump);
  return () => globalThis.removeEventListener?.(CHANGE_EVENT, bump);
}

/** Re-renders when the owner changes a role (`saveRoleChoice`); read the choices with [`roleChoices`]. */
export function useRoleChoicesVersion(): number {
  return useSyncExternalStore(subscribe, () => version, () => version);
}
