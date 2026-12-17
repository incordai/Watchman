// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState, useSyncExternalStore } from "react";
import { CliTabsRow, LOCAL_TAB, MANTHAN_PENDING, MANTHAN_TAB, notAvailable, tabTitle, type ModelTab } from "./CliTabs";
import {
  getHarnessAvailabilitySnapshot,
  isHarnessAvailable,
  subscribeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { getModelSnapshot, modelsFor, subscribeModels } from "../../sessions/model/models";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import {
  leadAgents,
  leadDefault,
  ORCHESTRATOR_ROLES,
  roleAgents,
  roleChoice,
  roleDefaultFor,
  saveRoleChoice,
  saveShownLead,
  shownLead,
  useRoleChoicesVersion,
  type OrchestratorRole,
  type RoleChoice,
} from "../../orchestration/model/orchestratorRoles";
import {
  providerAccounts,
  subscribeProviderAccounts,
  supportsProviderAccounts,
} from "../../providers/model/providerAccounts";
import {
  clearSlotProviderAccountId,
  explicitSlotProviderAccountId,
  orchRoleAccountSlotKey,
  setSlotProviderAccountId,
  slotProviderAccountsRevision,
  subscribeSlotProviderAccounts,
} from "../../providers/model/slotAccounts";
import { isModelSpec, resolvedEffortLabel, resolvedModelName } from "../model/resolvedDefaults";
import { Row, Select } from "./settingsControls";
import { subagentEffortOptions } from "./SubagentSettings";

/*
 * Settings › Agents › Orchestrator, the roles (the owner, 2026-11-17, docs/Watchman Orchestrator design, question 1):
 * the agent, model and effort of each orchestrator role, filled from the agents installed here and changeable by the
 * owner (`orchestration/model/orchestratorRoles.ts`). ONE SETUP PER LEAD (the owner, 2026-11-19): the owner picks the
 * agent that leads — Claude Code, Codex, Antigravity — and sets its roles; each lead keeps its own, and an orchestration
 * uses the setup of the agent its lead runs on. The planner is the lead itself, so its agent is the lead's; the builder
 * and reader may run on any company's agent. The effort lists every level the chosen model offers, as the sub-agent
 * settings do (`SubagentSettings.tsx` subagentEffortOptions). Rendered by `AgentsSettings.tsx` `OrchestratorSetting`.
 */

const DEFAULT = "default";
const AUTO_ACCOUNT = "__auto__";

const ROLE_TEXT: Record<OrchestratorRole, { label: string; description: string }> = {
  planner: {
    label: "Planner and checker",
    description:
      "The lead itself: writes the project's documents with you, splits the roadmap into modules, and checks the finished work against the documents.",
  },
  builder: {
    label: "Builder",
    description: "Builds one module from start to end, then is cleared.",
  },
  reader: {
    label: "Code reader",
    description:
      "Reads the code for the planner and, in an old project, comments every function with its topic. Cheap work: a fast model at low effort is enough.",
  },
};

/** The id a CLI takes for `model`: its own (native) id when the catalog has one. */
function cliModelId(model: { id: string; nativeId?: string }): string {
  return model.nativeId ?? model.id;
}

/** One role of `lead`'s setup: model and effort (the top company tabs already select the lead). */
function RoleRow({
  lead,
  role,
  installed,
}: {
  lead: HarnessId | null;
  role: OrchestratorRole;
  installed: HarnessId[];
}) {
  const text = ROLE_TEXT[role];
  const choice = lead ? roleChoice(role, installed, lead) : null;
  if (!lead || !choice) {
    return (
      <Row id={`orchestrator-${role}`} label={text.label} description={`${text.description} No installed agent can take this role yet.`}>
        {null}
      </Row>
    );
  }
  const fallback = leadDefault(role, installed, lead);
  const save = (next: RoleChoice | null) => saveRoleChoice(lead, role, next);
  const models = modelsFor(choice.harness);
  // Builder and Reader may run on any installed CLI (e.g. Claude lead with Codex GPT or Antigravity Gemini worker);
  // Planner is the lead itself, so its agent stays on `lead`.
  const selectableAgents =
    role === "planner"
      ? [lead]
      : roleAgents(role).filter((harness) => installed.includes(harness));
  const showAgentPicker = role !== "planner" && selectableAgents.length > 1;
  // The model this role runs on by default on the chosen agent (the config's row, `roleDefaultFor`).
  const roleModelDefault = roleDefaultFor(role, choice.harness)?.model ?? "";
  const chosenModel = models.find((model) => cliModelId(model) === choice.model);
  const named = chosenModel?.name ?? resolvedModelName(models, choice.model || roleModelDefault, HARNESS_TITLE[choice.harness]);
  const agentPrefix = choice.harness !== lead ? `${HARNESS_TITLE[choice.harness]} · ` : "";
  // The level by name, never the word "default" (`resolvedDefaults.ts`).
  const effort = `${choice.effort || resolvedEffortLabel(chosenModel)} effort`;
  const savedUnlisted =
    choice.model &&
    !isModelSpec(choice.model) &&
    choice.model !== roleModelDefault &&
    !models.some((model) => cliModelId(model) === choice.model);
  const roleSlotKey = orchRoleAccountSlotKey(lead, role);
  const accounts = supportsProviderAccounts(choice.harness) ? providerAccounts(choice.harness) : [];
  const savedAccountId = supportsProviderAccounts(choice.harness)
    ? explicitSlotProviderAccountId(roleSlotKey, choice.harness)
    : undefined;
  const accountNote =
    accounts.length > 1
      ? `, ${savedAccountId ? (accounts.find((a) => a.id === savedAccountId)?.label ?? "Auto") : "Auto (healthiest account)"}`
      : "";
  return (
    <Row
      // One lead's rows show at a time, so the role alone names the row (the settings search index's id).
      id={`orchestrator-${role}`}
      label={text.label}
      description={`${text.description} Now: ${agentPrefix}${named}, ${effort}${accountNote}.`}
    >
      {showAgentPicker ? (
        <Select
          label={`Agent for the ${text.label.toLowerCase()}`}
          value={choice.harness}
          onChange={(value) => {
            const nextHarness = value as HarnessId;
            if (nextHarness === choice.harness) return;
            void refreshHarnessCatalogs([nextHarness]);
            const nextDefault = roleDefaultFor(role, nextHarness);
            save({
              harness: nextHarness,
              model: nextDefault?.model ?? "",
              effort: nextDefault?.effort ?? choice.effort,
            });
          }}
          options={selectableAgents.map((harness) => ({
            value: harness,
            label: HARNESS_TITLE[harness],
          }))}
        />
      ) : null}
      <Select
        label={`Model for the ${text.label.toLowerCase()}`}
        value={choice.model === roleModelDefault || isModelSpec(choice.model) ? DEFAULT : choice.model || DEFAULT}
        onOpen={() => void refreshHarnessCatalogs([choice.harness], { force: true })}
        onChange={(value) => {
          // The role's default model on this agent, keeping the effort chosen.
          const model = value === DEFAULT ? roleModelDefault : value;
          save({ harness: choice.harness, model, effort: choice.effort });
        }}
        options={[
          { value: DEFAULT, label: resolvedModelName(models, roleModelDefault, HARNESS_TITLE[choice.harness]) },
          ...models.map((model) => ({ value: cliModelId(model), label: model.name })),
          ...(savedUnlisted ? [{ value: choice.model, label: choice.model }] : []),
        ]}
      />
      <Select
        label={`Effort for the ${text.label.toLowerCase()}`}
        value={choice.effort || DEFAULT}
        onChange={(value) => save({ ...choice, effort: value === DEFAULT ? "" : value })}
        options={subagentEffortOptions(models, choice.model, fallback?.model ?? "", choice.effort)}
      />
      {accounts.length > 1 && supportsProviderAccounts(choice.harness) ? (
        <Select
          label={`Account for the ${text.label.toLowerCase()}`}
          value={savedAccountId ?? AUTO_ACCOUNT}
          onChange={(value) => {
            if (!supportsProviderAccounts(choice.harness)) return;
            if (value === AUTO_ACCOUNT) clearSlotProviderAccountId(roleSlotKey, choice.harness);
            else setSlotProviderAccountId(roleSlotKey, choice.harness, value);
          }}
          options={[
            { value: AUTO_ACCOUNT, label: "Auto (healthiest)" },
            ...accounts.map((account) => ({ value: account.id, label: account.label })),
          ]}
        />
      ) : null}
    </Row>
  );
}

/**
 * The lead switcher and its three role rows; re-rendered when an agent is installed, its models load, or the owner
 * changes a role.
 */
export function OrchestratorRoles() {
  useRoleChoicesVersion();
  useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  useSyncExternalStore(subscribeHarnessAvailability, getHarnessAvailabilitySnapshot, getHarnessAvailabilitySnapshot);
  useSyncExternalStore(subscribeSlotProviderAccounts, slotProviderAccountsRevision, slotProviderAccountsRevision);
  const [, setAccountsTick] = useState(0);
  useEffect(() => subscribeProviderAccounts(() => setAccountsTick((n) => n + 1)), []);
  const installed = [...new Set(ORCHESTRATOR_ROLES.flatMap((role) => roleAgents(role)))].filter((harness) => isHarnessAvailable(harness));
  const leads = leadAgents(installed);
  // The lead picked last, kept with the roles, so the page opens on the setup the owner was working on.
  const lead = shownLead(leads);
  // The tabs every model setting has (`CliTabs.tsx`): each lead, then Local and Manthan, which cannot lead an
  // orchestration yet and say so (the owner, 2026-11-20: Incode, Local and Manthan in every model setting).
  // Every CLI that can lead, installed or not: one that is not installed shows not available (the owner, 2026-11-20).
  const missing = roleAgents("planner").filter((harness) => !leads.includes(harness));
  const tabs: ModelTab[] = [...leads, ...missing, LOCAL_TAB, MANTHAN_TAB];
  const [other, setOther] = useState<ModelTab | null>(null);
  const shown: ModelTab | null = other ?? lead;
  // Keyed by the list's text: it changes only when an agent is installed or removed.
  const installedKey = installed.join(",");
  useEffect(() => {
    if (installedKey) void refreshHarnessCatalogs(installedKey.split(",") as HarnessId[]);
  }, [installedKey]);
  const showTab = (tab: ModelTab) => {
    const asLead = leads.find((harness) => harness === tab);
    setOther(asLead ? null : tab);
    if (asLead) saveShownLead(asLead);
  };
  return (
    <>
      <CliTabsRow
        id="orchestrator-lead"
        label="Lead"
        description="Each agent that can lead keeps its own setup of the roles below; an orchestration uses the setup of the agent its lead runs on."
        clis={tabs}
        shown={shown}
        onShow={showTab}
      />
      {other ? (
        <Row
          id="orchestrator-lead-pending"
          label={tabTitle(other)}
          description={
            other === MANTHAN_TAB
              ? MANTHAN_PENDING
              : other === LOCAL_TAB
                ? "This machine's own model cannot lead an orchestration yet: an orchestration needs an agent CLI to plan and build."
                : notAvailable(other)
          }
        >
          {null}
        </Row>
      ) : (
        ORCHESTRATOR_ROLES.map((role) => (
          <RoleRow key={`${lead}-${role}`} lead={lead} role={role} installed={installed} />
        ))
      )}
    </>
  );
}
