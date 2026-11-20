// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  getHarnessAvailabilitySnapshot,
  isHarnessAvailable,
  subscribeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { getModelSnapshot, subscribeModels } from "../../sessions/model/models";
import { ENGINE_HARNESSES, engineAgent, engineChoice, engineModel } from "../../automations/model/builtinSetups";
import { fetchAudit, saveAudit, type AuditSettings } from "../../memory/model/backgroundAgents";
import { Group, Row } from "./settingsControls";
import { JobModelRow, type JobChoice } from "./JobModelRow";

/*
 * Settings › Agents › the auditor's model (the owner, 2026-11-19: every job's model on the Agents page, each company
 * with its model and effort side by side). The engine keeps it (`audit::AuditSettings` agent, audit_model, effort),
 * the same fields the auditor's own panel saves (`automations/ui/builtin/AuditorEditor.tsx`); everything else in
 * the auditor's settings is sent back as the engine gave it. Blank model: the engine picks, as before.
 */

/** The row's choice from the engine's settings. */
function choiceOf(settings: AuditSettings): JobChoice {
  const picked = engineChoice(settings.agent, settings.audit_model);
  return { harness: picked.harness, model: settings.audit_model.trim() ? picked.model : "", effort: settings.effort };
}

export function AuditorModelSetting() {
  useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  useSyncExternalStore(subscribeHarnessAvailability, getHarnessAvailabilitySnapshot, getHarnessAvailabilitySnapshot);
  const [settings, setSettings] = useState<AuditSettings | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetchAudit().then(
      (state) => {
        if (alive) setSettings(state.settings);
      },
      (error: unknown) => {
        if (alive) setProblem(error instanceof Error ? error.message : String(error));
      },
    );
    return () => {
      alive = false;
    };
  }, []);

  const agents = ENGINE_HARNESSES.filter((harness) => isHarnessAvailable(harness));
  const save = (next: JobChoice) => {
    if (!settings) return;
    const sent: AuditSettings = {
      ...settings,
      agent: engineAgent(next.harness),
      audit_model: engineModel(next.model),
      // The checker runs on the auditor's agent: a new agent puts it back on the auditor's model.
      coder_model: next.harness === choiceOf(settings).harness ? settings.coder_model : "",
      effort: next.effort,
    };
    setSettings(sent);
    saveAudit(sent).then(
      (state) => setSettings(state.settings),
      (error: unknown) => setProblem(error instanceof Error ? error.message : String(error)),
    );
  };

  return (
    <Group title="Auditor" description="The model the code auditor reads your changes with.">
      {settings && agents.length > 0 ? (
        <JobModelRow
          id="auditor-model"
          label="Auditor"
          description={
            problem ??
            "Reads each changed file and raises what it finds; its checker confirms each finding on the same agent. Agent's default: the engine picks the strongest model of that agent."
          }
          agents={agents}
          choice={choiceOf(settings)}
          onChange={save}
        />
      ) : (
        <Row
          id="auditor-model"
          label="Auditor"
          description={problem ?? (settings ? "No agent the auditor can run on is installed." : "Asking the memory engine…")}
        >
          {null}
        </Row>
      )}
    </Group>
  );
}
