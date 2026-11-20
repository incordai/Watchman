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
import { JOBS_HARNESSES, engineAgent, engineModel, jobsChoice } from "../../automations/model/builtinSetups";
import { fetchJobs, saveJobs, type JobsSettings } from "../../memory/model/backgroundAgents";
import { Group, Row } from "./settingsControls";
import { JobModelRow, type JobChoice } from "./JobModelRow";

/*
 * Settings › Agents › the memory engine's own model jobs (the owner, 2026-11-19: "even the prompt model settings";
 * every job's model on the Agents page, each company with its model and effort side by side): the engine's title job,
 * which also reads each of your prompts for its topics (the request reader, Inmem `prompt_read_api.rs`) and runs the
 * dream cycle's labelling. The engine keeps it (`JobsSettings` agent, local_model, effort), the fields the
 * Background jobs panel saves (`automations/ui/builtin/BackgroundJobsPanel.tsx`); the rest goes back as the engine
 * gave it. It may run on the engine's own model on this machine (Incord Mini) as well as an agent CLI.
 */

function choiceOf(settings: JobsSettings): JobChoice {
  const picked = jobsChoice(settings.agent, settings.local_model);
  return { harness: picked.harness, model: settings.local_model.trim() ? picked.model : "", effort: settings.effort };
}

export function TitleJobModelSetting() {
  useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  useSyncExternalStore(subscribeHarnessAvailability, getHarnessAvailabilitySnapshot, getHarnessAvailabilitySnapshot);
  const [settings, setSettings] = useState<JobsSettings | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetchJobs().then(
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

  const agents = JOBS_HARNESSES.filter((harness) => isHarnessAvailable(harness));
  const save = (next: JobChoice) => {
    if (!settings) return;
    const sent: JobsSettings = { ...settings, agent: engineAgent(next.harness), local_model: engineModel(next.model), effort: next.effort };
    setSettings(sent);
    saveJobs(sent).then(
      (state) => setSettings(state.settings),
      (error: unknown) => setProblem(error instanceof Error ? error.message : String(error)),
    );
  };

  return (
    <Group title="Memory jobs" description="The model the memory engine reads your prompts with, names sessions and topics with.">
      {settings && agents.length > 0 ? (
        <JobModelRow
          id="title-job-model"
          label="Prompts, titles and topics"
          description={
            problem ??
            "Reads each prompt you send for its topics (short ones like yes or ok are skipped), names sessions, and labels memory. A small, fast model at low effort is enough."
          }
          agents={agents}
          choice={choiceOf(settings)}
          onChange={save}
        />
      ) : (
        <Row
          id="title-job-model"
          label="Prompts, titles and topics"
          description={problem ?? (settings ? "No agent these jobs can run on is installed." : "Asking the memory engine…")}
        >
          {null}
        </Row>
      )}
    </Group>
  );
}
