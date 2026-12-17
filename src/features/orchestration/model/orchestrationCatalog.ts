// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { HARNESSES } from "../../sessions/model/session";
import { modelEffortSetting, modelsFor, type AgentModel } from "../../sessions/model/models";
import { incodeEffortLevels } from "../../../integrations/harness/core/backgroundEffort";
import {
  isHarnessAvailable,
  probeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs, workRefusalOf } from "../../../integrations/harness/core/registry";
import { apiSourcesSnapshot } from "../../settings/model/apiSources";
import { validateOrchestrationSettings, type OrchestrationChoice } from "./orchestrationPlan";
import { roleChoice, roleChoices, type RoleChoice } from "./orchestratorRoles";
import { SUBAGENT_LIMIT_DEFAULT, fetchSubagentLimit } from "../../settings/model/subagentLimit";
import {
  apiModelHasOrchestratorCredits,
  headroomOf,
  incodeDrivenTarget,
  modelDisabledReason,
  nearLimit,
} from "../../providers/model/cliFallback";
import { refreshApiCredits, refreshIncordCredits } from "../../providers/model/incordCredits";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  providerAccounts,
  supportsProviderAccounts,
} from "../../providers/model/providerAccounts";
import type { RateLimitProvider } from "../../providers/model/rateLimits";
import { getCachedRateLimits, loadRateLimits } from "../../providers/model/rateLimitsCache";
import { offerSandboxSetup } from "./sandboxSetup";
import type { HarnessId, RuntimeMode } from "../../sessions/model/session";

const AVAILABILITY_WARM_TIMEOUT_MS = 4_000;

const METERED_HARNESS: Partial<Record<HarnessId, RateLimitProvider>> = {
  claude: "claude",
  codex: "codex",
  antigravity: "antigravity",
};

/**
 * Warm live CLI auth/quota readings across ALL configured accounts of each metered provider
 * (plus API credit balances) before building the orchestrator catalog, so expired/depleted
 * primary accounts never hide models that a healthy secondary account can still run.
 */
async function warmProviderAvailability(installed: readonly HarnessId[]): Promise<void> {
  const tasks: Promise<unknown>[] = [];
  for (const harness of installed) {
    const provider = METERED_HARNESS[harness];
    if (!provider) continue;
    const accounts = supportsProviderAccounts(harness)
      ? providerAccounts(harness)
      : [{ id: DEFAULT_PROVIDER_ACCOUNT_ID }];
    for (const account of accounts) {
      const status = getCachedRateLimits(provider, account.id).status;
      if (status === "idle" || status === "fetching") {
        tasks.push(loadRateLimits(provider, account.id).catch(() => undefined));
      }
    }
  }
  if (installed.includes("incode")) {
    tasks.push(refreshApiCredits().catch(() => undefined));
    tasks.push(refreshIncordCredits().catch(() => undefined));
  }
  if (tasks.length === 0) return;
  await Promise.race([
    Promise.allSettled(tasks),
    new Promise<void>((resolve) => setTimeout(resolve, AVAILABILITY_WARM_TIMEOUT_MS)),
  ]);
}

function accountIdsForModel(
  harness: HarnessId,
  modelId: string,
  nativeId?: string,
): string[] {
  const effectiveHarness =
    harness === "incode" || harness === "api"
      ? (incodeDrivenTarget(nativeId ?? modelId)?.cli ?? harness)
      : harness;
  if (!supportsProviderAccounts(effectiveHarness)) {
    return [DEFAULT_PROVIDER_ACCOUNT_ID];
  }
  const accounts = providerAccounts(effectiveHarness);
  return accounts.length > 0 ? accounts.map((a) => a.id) : [DEFAULT_PROVIDER_ACCOUNT_ID];
}

/**
 * Best live headroom across all configured accounts of `harness` (skipping signed-out/disabled
 * accounts when a healthy sibling account exists), so multi-account providers stay available
 * whenever at least one account can serve `model`.
 */
export function bestMultiAccountHeadroom(
  harness: HarnessId,
  model: string,
  harnessAvailable: (id: HarnessId) => boolean = () => true,
  nativeId?: string,
): number | null {
  const ids = accountIdsForModel(harness, model, nativeId);
  if (ids.length <= 1) return headroomOf(harness, model, ids[0]);
  let best: number | null = null;
  let sawUnmeteredHealthy = false;
  for (const accountId of ids) {
    const reason = modelDisabledReason(
      { id: model, harness, ...(nativeId ? { nativeId } : {}) },
      harnessAvailable,
      accountId,
    );
    if (reason != null) continue;
    const left = headroomOf(harness, model, accountId);
    if (left == null) {
      sawUnmeteredHealthy = true;
      continue;
    }
    if (best == null || left > best) best = left;
  }
  if (best != null && !nearLimit(best)) return best;
  if (sawUnmeteredHealthy) return null;
  return best ?? headroomOf(harness, model, ids[0]);
}

/**
 * NEVER GIVE THE ORCHESTRATOR A LOGGED-OUT, UNAVAILABLE, OR LIMIT-REACHED MODEL (the owner, 2026-12-01):
 * drops any model only when EVERY configured account of its provider is signed out, expired, auth-failed,
 * 429 rate-limited, $0-credit, or at/below the 1% usage limit floor (`nearLimit`). When a secondary
 * Antigravity/Claude/Codex account is healthy, the provider's models remain selectable for orchestration.
 */
export function filterSelectableOrchestrationModels<
  T extends Pick<AgentModel, "id" | "harness" | "nativeId">,
>(
  models: readonly T[],
  harnessAvailable: (id: HarnessId) => boolean = isHarnessAvailable,
  headroom?: (harness: HarnessId, model: string) => number | null,
  disabled?: (item: Pick<AgentModel, "id" | "harness" | "nativeId">) => unknown,
): T[] {
  return models.filter((item) => {
    if (headroom || disabled) {
      const dis = disabled
        ? disabled(item)
        : modelDisabledReason(item, harnessAvailable);
      if (dis != null) return false;
      const left = headroom ? headroom(item.harness, item.id) : headroomOf(item.harness, item.id);
      return !nearLimit(left);
    }
    const ids = accountIdsForModel(item.harness, item.id, item.nativeId);
    return ids.some((accountId) => {
      if (modelDisabledReason(item, harnessAvailable, accountId) != null) return false;
      const left = headroomOf(item.harness, item.id, accountId);
      return !nearLimit(left);
    });
  });
}

/**
 * NEVER A PROVIDER NEAR ITS USAGE LIMIT (the owner, 2026-11-23): each catalog model whose provider has 1% or less left of
 * its tightest usage window across ALL configured accounts is marked `nearLimit`; the engine tells the lead never to give
 * it a task while another model fits, and refuses a plan that does (Inmem `plan.rs` price_check). A model with no usage
 * data is not marked. `headroom` is the reading, for tests.
 */
export function markNearLimit<T extends { harness: HarnessId; model: string }>(
  choices: readonly T[],
  headroom: (harness: HarnessId, model: string) => number | null = (harness, model) =>
    bestMultiAccountHeadroom(harness, model),
): (T & { nearLimit?: true })[] {
  return choices.map((choice) => (nearLimit(headroom(choice.harness, choice.model)) ? { ...choice, nearLimit: true as const } : choice));
}

/**
 * A role's model as an entry of the catalog the lead picks from: the role keeps the id the agent's CLI takes (a
 * native id, or Claude's family alias), the catalog its own id, so the model is matched on either. Null when the
 * catalog lists no such model.
 *
 * The role's effort rides with it (the owner, 2026-11-19), twice: as `effort` for the card to show, and as the model's
 * own effort setting (`modelSettings`, keyed `effort`, `reasoningEffort`, `thinking`, … as `modelEffortSetting` names
 * it), which the engine gives each task on the role's model and the worker's session starts with
 * (`engineOrchestrator.ts`). A model with no effort setting carries only `effort`.
 */
export function roleAsChoice(
  role: RoleChoice | null,
  catalog: (harness: HarnessId) => Pick<AgentModel, "id" | "nativeId" | "name" | "settings">[],
): OrchestrationChoice | null {
  if (!role || !role.model) return null;
  let model = catalog(role.harness).find((entry) => entry.id === role.model || entry.nativeId === role.model);
  if (!model && role.harness === "incode" && catalog === modelsFor && role.model.includes("::")) {
    const hit = apiSourcesSnapshot()
      .flatMap((source) => source.models)
      .find((entry) => entry.value === role.model);
    const effortLevels = incodeEffortLevels();
    model = {
      id: `incode:${role.model}`,
      nativeId: role.model,
      name: hit?.label ?? role.model,
      ...(effortLevels.length
        ? {
            settings: [
              {
                id: "effort",
                label: "Effort",
                kind: "select" as const,
                value: "default",
                options: ["default", ...effortLevels].map((value) => ({ value, label: value })),
              },
            ],
          }
        : {}),
    };
  }
  if (!model) return null;
  const setting = role.effort ? modelEffortSetting(model as AgentModel) : undefined;
  return {
    harness: role.harness,
    model: model.id,
    name: model.name,
    ...(role.effort ? { effort: role.effort } : {}),
    ...(setting ? { modelSettings: { [setting.id]: role.effort } } : {}),
  };
}

/**
 * THE LEAD RUNS ON THE PLANNER ROLE'S MODEL, ALWAYS (the owner, 2026-11-21: the orchestrator ran on Sonnet; the planner
 * role is Opus, high). Orchestrator is every session's default mode now (`submitMode.ts`), so the owner never turns it on
 * and the composer's switch to the planner's model (`Composer.tsx`, `orchestratorRoles.ts` `leadSwitch`) never ran: the
 * lead's planning turn and the card's author were whatever model the composer held. This is the role's model for a lead on
 * `harness`, read where the message is sent (`useSubmitSession.ts`): the owner's own choice in Settings › Agents ›
 * Orchestrator wins, else the shipped default (`memory-engine.json` `watchman.orchestrator_roles`). It keeps the lead's
 * own agent (switching it would hand the conversation to another agent): each agent that can lead has its own planner row.
 * Null for an agent with no planner model in the catalog, which then keeps the model it has. `installed` and `catalog`
 * are the agents installed and each one's model list.
 */
export function leadModelFor(
  harness: HarnessId,
  installed: readonly HarnessId[],
  catalog: (harness: HarnessId) => Pick<AgentModel, "id" | "nativeId" | "name" | "settings">[],
  sessionModel: string | null = null,
): OrchestrationChoice | null {
  const role = roleChoice("planner", installed, harness, sessionModel);
  return role && role.harness === harness ? roleAsChoice(role, catalog) : null;
}

/**
 * What a session on `harness` and `model` is switched to for an orchestration it leads: the planner role's model and
 * effort on its own agent ([`leadModelFor`]), merged over the session's own model settings; null when it already runs
 * on it, or no planner model applies. Read by `useSubmitSession.ts`.
 */
export function leadSwitchFor(
  session: { harness: HarnessId; model: string; modelSettings?: Record<string, string> },
  installed: readonly HarnessId[],
  catalog: (harness: HarnessId) => Pick<AgentModel, "id" | "nativeId" | "name" | "settings">[],
): { model: string; name: string; modelSettings: Record<string, string> } | null {
  const lead = leadModelFor(session.harness, installed, catalog, session.model);
  if (!lead) return null;
  const modelSettings = { ...(session.modelSettings ?? {}), ...(lead.modelSettings ?? {}) };
  const same = lead.model === session.model && Object.entries(modelSettings).every(([key, value]) => session.modelSettings?.[key] === value);
  return same ? null : { model: lead.model, name: lead.name, modelSettings };
}

/** [`leadSwitchFor`] over the agents installed here and their live model lists. */
export function leadSwitchHere(session: { harness: HarnessId; model: string; modelSettings?: Record<string, string> }) {
  return leadSwitchFor(session, HARNESSES.filter(isHarnessAvailable), modelsFor);
}

/**
 * Discover worker choices only when the user sends an orchestration request. `lead`: the agent the lead runs on,
 * whose own setup of the roles the card takes (the owner, 2026-11-19: each CLI keeps its own).
 */
export async function discoverOrchestrationSettings(
  lead: HarnessId | null = null,
  runtimeMode: RuntimeMode | null = null,
  leadModel: string | null = null,
) {
  await probeHarnessAvailability();
  const available = HARNESSES.filter(isHarnessAvailable);
  await refreshHarnessCatalogs(available);
  // WORKERS ONLY WHERE THEY CAN RUN IN THIS MODE (the owner, 2026-11-25): a provider that would refuse a working turn
  // in the session's mode (`workRefusalOf`; agy on its CLI in Supervised or Auto, which never asks before an edit) is
  // left out of the workers and the roles, so its editing tasks go to a provider that asks. The lead's own plan turn is
  // not a working turn and still runs there.
  const refused = runtimeMode
    ? new Set((await Promise.all(available.map(async (h) => ((await workRefusalOf(h, runtimeMode)) ? h : null)))).filter((h): h is HarnessId => h !== null))
    : new Set<HarnessId>();
  // The first time agy is left out for want of our sandbox, Watchman offers to set it up (`sandboxSetup.ts`); once it
  // is ready, agy is asked again and, confined to its worktree, takes its place among the workers.
  if (runtimeMode && refused.has("antigravity") && (await offerSandboxSetup())) {
    if (!(await workRefusalOf("antigravity", runtimeMode))) refused.delete("antigravity");
  }
  const installed = available.filter((h) => !refused.has(h));
  await warmProviderAvailability(installed);
  // The owner's sub-agent limit, as the engine keeps it (gap 6 of orchestration-check.md): the card
  // starts there and offers no more. The engine's default when it cannot say.
  const limit = (await fetchSubagentLimit().catch(() => SUBAGENT_LIMIT_DEFAULT)).value;
  // Filter out logged-out, unavailable, 429, $0-credit, unverified-credit API, and limit-reached models before the lead sees the catalog.
  // Also exclude Incode's CLI-wrapper duplicates (`incode:antigravity::*`, `incode:codex::*`, `incode:claude-code::*`)
  // whenever the lead is a native CLI (not Incode) or the wrapped CLI itself was refused by `runtimeMode`.
  const leadApiRoute =
    lead === "incode" && leadModel
      ? leadModel.replace(/^incode:/i, "").split("::")[0]?.trim().toLowerCase()
      : "";
  const selectableModels = filterSelectableOrchestrationModels(
    installed
      .filter(isHarnessAvailable)
      .flatMap((harness) =>
        modelsFor(harness)
          .filter((entry) => {
            if (harness !== "incode") return true;
            const driven = incodeDrivenTarget(entry.nativeId ?? entry.id);
            if (driven) {
              if (refused.has(driven.cli)) return false;
              if (lead && lead !== "incode") return false;
              return true;
            }
            const raw = (entry.nativeId ?? entry.id).replace(/^incode:/i, "").trim();
            const sep = raw.indexOf("::");
            const route = (sep > 0 ? raw.slice(0, sep) : raw).trim().toLowerCase();
            const modelPart = (sep > 0 ? raw.slice(sep + 2) : "").trim();
            // Keep the exact API route the owner explicitly chose as lead (if not errored/depleted);
            // for every other API route, require verified credits or active free-tier quota.
            if (lead === "incode" && leadApiRoute && route === leadApiRoute) {
              return true;
            }
            return apiModelHasOrchestratorCredits(route, modelPart);
          })
          .map((entry) => ({ ...entry, harness })),
      ),
    isHarnessAvailable,
  );
  const selectableKeys = new Set(selectableModels.map((m) => `${m.harness}\0${m.id}`));
  const usableRole = (choice: OrchestrationChoice | null): OrchestrationChoice | null =>
    choice && selectableKeys.has(`${choice.harness}\0${choice.model}`) ? choice : null;
  // The owner's roles for this lead (Settings › Agents › Orchestrator), kept only when their model is actually usable.
  const roles = roleChoices(installed, lead, leadModel);
  return validateOrchestrationSettings({
    maxWorkers: limit,
    workerLimit: limit,
    choices: markNearLimit(
      selectableModels.map(({ harness, id, name }) => ({
        harness,
        model: id,
        name,
      })),
    ),
    roles: {
      builder: roles.builder && refused.has(roles.builder.harness) ? null : usableRole(roleAsChoice(roles.builder, modelsFor)),
      reader: roles.reader && refused.has(roles.reader.harness) ? null : usableRole(roleAsChoice(roles.reader, modelsFor)),
    },
  });
}
