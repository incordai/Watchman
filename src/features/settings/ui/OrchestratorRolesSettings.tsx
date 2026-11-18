// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useSyncExternalStore } from "react";
import {
  getHarnessAvailabilitySnapshot,
  isHarnessAvailable,
  subscribeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { getModelSnapshot, modelsFor, subscribeModels } from "../../sessions/model/models";
import { HARNESS_TITLE } from "../../sessions/model/session";
import {
  defaultRoleChoice,
  ORCHESTRATOR_ROLES,
  roleAgents,
  roleChoice,
  roleDefaultFor,
  saveRoleChoice,
  useRoleChoicesVersion,
  type OrchestratorRole,
} from "../../orchestration/model/orchestratorRoles";
import { Row, Select } from "./settingsControls";

/*
 * Settings › Agents › Orchestrator, the roles (the owner, 2026-11-17, docs/Watchman Orchestrator design, question 1):
 * the agent and model of each orchestrator role, filled from the agents installed here and changeable by the owner
 * (`orchestration/model/orchestratorRoles.ts`). Rendered by `AgentsSettings.tsx` `OrchestratorSetting`.
 */

const DEFAULT = "default";

const ROLE_TEXT: Record<OrchestratorRole, { label: string; description: string }> = {
  planner: {
    label: "Planner and checker",
    description:
      "Writes the project's documents with you, splits the roadmap into modules, and checks the finished work against the documents.",
  },
  builder: {
    label: "Builder",
    description: "Builds one module from start to end, then is cleared. Each module can run on its own agent.",
  },
  reader: {
    label: "Code reader",
    description: "Reads parts of the code for the planner, quickly and cheaply, so the plan knows what is there.",
  },
};

/** The id a CLI takes for `model`: its own (native) id when the catalog has one. */
function cliModelId(model: { id: string; nativeId?: string }): string {
  return model.nativeId ?? model.id;
}

function RoleRow({ role }: { role: OrchestratorRole }) {
  const agents = roleAgents(role).filter((harness) => isHarnessAvailable(harness));
  const choice = roleChoice(role, agents);
  const fallback = defaultRoleChoice(role, agents);
  const text = ROLE_TEXT[role];
  if (!choice) {
    return (
      <Row id={`orchestrator-${role}`} label={text.label} description={`${text.description} No installed agent can take this role yet.`}>
        {null}
      </Row>
    );
  }
  const models = modelsFor(choice.harness);
  const isDefault = fallback !== null && choice.harness === fallback.harness && choice.model === fallback.model;
  const named = models.find((model) => cliModelId(model) === choice.model)?.name ?? (choice.model || "the agent's own default");
  return (
    <Row
      id={`orchestrator-${role}`}
      label={text.label}
      description={`${text.description} Now: ${HARNESS_TITLE[choice.harness]}, ${named}${isDefault ? " (the default)" : ""}.`}
    >
      <Select
        label={`Agent for the ${text.label.toLowerCase()}`}
        value={choice.harness}
        options={agents.map((harness) => ({ value: harness, label: HARNESS_TITLE[harness] }))}
        onChange={(value) => {
          const harness = agents.find((agent) => agent === value);
          if (!harness) return;
          // Back to the default when it is the default agent; else that agent's default for this role.
          saveRoleChoice(role, harness === fallback?.harness ? null : roleDefaultFor(role, harness));
        }}
      />
      <Select
        label={`Model for the ${text.label.toLowerCase()}`}
        value={isDefault ? DEFAULT : choice.model || DEFAULT}
        onOpen={() => void refreshHarnessCatalogs([choice.harness], { force: true })}
        onChange={(value) => {
          if (value === DEFAULT) {
            saveRoleChoice(role, choice.harness === fallback?.harness ? null : roleDefaultFor(role, choice.harness));
            return;
          }
          saveRoleChoice(role, { harness: choice.harness, model: value, effort: choice.effort });
        }}
        options={[
          { value: DEFAULT, label: "Default for this role" },
          ...models.map((model) => ({ value: cliModelId(model), label: model.name })),
          // A saved model the catalog no longer lists still shows as chosen.
          ...(choice.model && !isDefault && !models.some((model) => cliModelId(model) === choice.model)
            ? [{ value: choice.model, label: choice.model }]
            : []),
        ]}
      />
    </Row>
  );
}

/** The three role rows; re-rendered when an agent is installed, its models load, or the owner changes a role. */
export function OrchestratorRoles() {
  useRoleChoicesVersion();
  useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  useSyncExternalStore(subscribeHarnessAvailability, getHarnessAvailabilitySnapshot, getHarnessAvailabilitySnapshot);
  const installed = [...new Set(ORCHESTRATOR_ROLES.flatMap((role) => roleAgents(role)))].filter((harness) =>
    isHarnessAvailable(harness),
  );
  // Keyed by the list's text: it changes only when an agent is installed or removed.
  const installedKey = installed.join(",");
  useEffect(() => {
    if (installedKey) void refreshHarnessCatalogs(installedKey.split(",") as typeof installed);
  }, [installedKey]);
  return (
    <>
      {ORCHESTRATOR_ROLES.map((role) => (
        <RoleRow key={role} role={role} />
      ))}
    </>
  );
}
