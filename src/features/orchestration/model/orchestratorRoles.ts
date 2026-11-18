// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
import { watchman } from "../../../../src-tauri/memory-engine.json";
import { cleanEffort, cleanModel, tierModel } from "../../providers/model/subagentPrefs";
import type { HarnessId } from "../../sessions/model/session";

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
 */

export type OrchestratorRole = "planner" | "builder" | "reader";
export const ORCHESTRATOR_ROLES: readonly OrchestratorRole[] = ["planner", "builder", "reader"];

/** One role's agent, model and effort. `model` or `effort` empty: the agent's own default. */
export type RoleChoice = { harness: HarnessId; model: string; effort: string };

type ConfigRow = { model?: unknown; effort?: unknown };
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

/** `role`'s default on `harness` (when the owner picks that agent for it), or null where the config has none. */
export function roleDefaultFor(role: OrchestratorRole, harness: HarnessId): RoleChoice | null {
  const row = config[harness]?.[role];
  if (!row) return null;
  return { harness, model: tierModel(harness, row.model), effort: cleanEffort(row.effort) };
}

const KEY = "watchman.orchestratorRoles";
const CHANGE_EVENT = "watchman:orchestratorroleschange";

function readSaved(): Partial<Record<OrchestratorRole, RoleChoice>> {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object") return {};
    const out: Partial<Record<OrchestratorRole, RoleChoice>> = {};
    for (const role of ORCHESTRATOR_ROLES) {
      const value = (parsed as Record<string, unknown>)[role];
      if (!value || typeof value !== "object") continue;
      const { harness, model, effort } = value as Record<string, unknown>;
      if (typeof harness !== "string" || !harness) continue;
      out[role] = { harness: harness as HarnessId, model: cleanModel(model), effort: cleanEffort(effort) };
    }
    return out;
  } catch {
    // No storage (a private window), or a value another version wrote: the defaults stand.
    return {};
  }
}

/**
 * The model `role` runs on: the owner's choice while its agent is still `installed`, else the default
 * ([`defaultRoleChoice`]). Null when no installed agent can take the role.
 */
export function roleChoice(role: OrchestratorRole, installed: readonly HarnessId[]): RoleChoice | null {
  const saved = readSaved()[role];
  if (saved && installed.includes(saved.harness)) return saved;
  return defaultRoleChoice(role, installed);
}

/** Every role's model ([`roleChoice`]). */
export function roleChoices(installed: readonly HarnessId[]): Record<OrchestratorRole, RoleChoice | null> {
  return {
    planner: roleChoice("planner", installed),
    builder: roleChoice("builder", installed),
    reader: roleChoice("reader", installed),
  };
}

/**
 * The lead's agent and model when the owner turns the orchestrator on in a new conversation: the planner role (the
 * owner, 2026-11-17, docs/Watchman Orchestrator design, question 1: the planner plans and checks). The role keeps the
 * id the agent's CLI takes; the composer's picker takes the catalog's id, so the model is matched on either. Null when
 * no installed agent can plan or its catalog lists no such model. Read by `sessions/ui/Composer.tsx`.
 */
export function plannerPick(
  installed: readonly HarnessId[],
  catalog: (harness: HarnessId) => readonly { id: string; nativeId?: string }[],
): { harness: HarnessId; model: string } | null {
  const planner = roleChoice("planner", installed);
  if (!planner?.model) return null;
  const model = catalog(planner.harness).find((entry) => entry.id === planner.model || entry.nativeId === planner.model);
  return model ? { harness: planner.harness, model: model.id } : null;
}

/** Keep the owner's choice for `role`; `null` goes back to the default. */
export function saveRoleChoice(role: OrchestratorRole, choice: RoleChoice | null): void {
  const all = readSaved();
  if (choice) {
    all[role] = { harness: choice.harness, model: cleanModel(choice.model), effort: cleanEffort(choice.effort) };
  } else {
    delete all[role];
  }
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(all));
  } catch {
    // No storage: the choice lasts until the page closes, through the event below.
  }
  globalThis.dispatchEvent?.(new Event(CHANGE_EVENT));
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
