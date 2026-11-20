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
import { projectName } from "../../../shared/lib/paths";
import { ENGINE_HARNESSES, engineAgent, engineChoice, engineModel } from "../../automations/model/builtinSetups";
import { fetchProxyConfig, SAFE_DECISION, saveProxyConfig, type ProxyConfig, type ProxyDecision } from "../../memory/model/proxy";
import { Group } from "./settingsControls";
import { JobModelRow, type JobChoice } from "./JobModelRow";

/*
 * Settings › Agents › the proxy's model (the owner, 2026-11-19: every job's model on the Agents page, each company
 * with its model and effort side by side). The proxy is set up per project (Automations › Proxy), and each project's
 * brief carries its own decision (`proxy.ts` ProxyDecision agent, model, effort), so there is one row per project
 * the proxy watches. A row changes those three fields only; the brief and every other project are sent back as the
 * engine gave them (`saveProxyConfig`), as the proxy's own panel does (`automations/ui/builtin/ProxyEditor.tsx`).
 */

function choiceOf(decision: ProxyDecision): JobChoice {
  const picked = engineChoice(decision.agent, decision.model);
  return { harness: picked.harness, model: decision.model.trim() ? picked.model : "", effort: decision.effort };
}

export function ProxyModelSetting() {
  useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  useSyncExternalStore(subscribeHarnessAvailability, getHarnessAvailabilitySnapshot, getHarnessAvailabilitySnapshot);
  const [config, setConfig] = useState<ProxyConfig | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetchProxyConfig().then(
      (fresh) => {
        if (alive) setConfig(fresh);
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
  const save = (project: string, next: JobChoice) => {
    if (!config) return;
    const sent: ProxyConfig = {
      ...config,
      briefs: config.briefs.map((brief) =>
        brief.project === project
          ? {
              ...brief,
              decision: {
                ...(brief.decision ?? SAFE_DECISION),
                agent: engineAgent(next.harness),
                model: engineModel(next.model),
                effort: next.effort,
              },
            }
          : brief,
      ),
    };
    saveProxyConfig(config, sent).then(
      () => setConfig(sent),
      (error: unknown) => setProblem(error instanceof Error ? error.message : String(error)),
    );
  };

  return (
    <Group title="Proxy" description="The model the proxy decides with, for each project it watches.">
      {config && config.briefs.length > 0 && agents.length > 0 ? (
        config.briefs.map((brief) => (
          <JobModelRow
            key={brief.project}
            id={`proxy-model-${brief.project}`}
            label={`Proxy for ${projectName(brief.project)}`}
            description={problem ?? "Reviews and answers for you in this project. Agent's default: that agent's own default model."}
            agents={agents}
            choice={choiceOf(brief.decision ?? SAFE_DECISION)}
            onChange={(next) => save(brief.project, next)}
          />
        ))
      ) : (
        <p className="px-1 py-2 text-[12px] text-content/55">
          {problem ??
            (!config
              ? "Asking the memory engine…"
              : agents.length === 0
                ? "No agent the proxy can run on is installed."
                : "The proxy watches no project yet: set it up in Automations › Proxy.")}
        </p>
      )}
    </Group>
  );
}
