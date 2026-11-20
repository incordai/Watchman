// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState, useSyncExternalStore } from "react";
import { ENGINE_API } from "../../../config/engineApi";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { engineAgent } from "../../automations/model/builtinSetups";
import { engineJson } from "../../memory/model/memoryEngine";
import { getModelSnapshot, modelsFor, subscribeModels } from "../../sessions/model/models";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import {
  backgroundModelFor,
  backgroundModelSnapshot,
  saveBackgroundModelFor,
  subscribeBackgroundModel,
} from "../model/backgroundModel";
import {
  CliTabsRow,
  LOCAL_EFFORTS,
  LOCAL_TAB,
  MANTHAN_PENDING,
  MANTHAN_TAB,
  NOT_AVAILABLE_OPTIONS,
  notAvailable,
  tabAvailable,
  useInstalledClis,
  useShownCli,
} from "./CliTabs";
import { jobEffortOptions } from "./JobModelRow";
import { Group, Row, Select } from "./settingsControls";

/*
 * SETTINGS › AGENTS › JOB MODELS (the owner, 2026-11-20: "every place we have a model needs all four the same way, as
 * the orchestrator"): a tab per installed agent CLI, and under it that CLI's model (and effort) for each job. A job runs
 * on the CLI the user works with (the project's agent, else the one installed) and takes that CLI's choice here; a CLI
 * with none runs the job's own default. The main choice is here, not in each job's own panel.
 *   - Background jobs: Watchman's session titles, branch names, commit and PR text, kept on this machine
 *     (`backgroundModel.ts` backgroundModelFor, read by `textHarness.ts` pickBackgroundText). A model only: those
 *     jobs' generators take no effort.
 *   - Titles and prompt reader, Auditor and Insi, Proxy: the engine's jobs, kept by the engine (`settings::AgentModels`,
 *     `/v1/memory/settings/agent-models`; read by Inmem `title_job`, `audit::auditor_run_in`, `proxy::make_synth`).
 * The engine keys a CLI by its own name (`engineAgent`: Antigravity is `agy`) and keeps the CLI's own model id.
 * Rendered by `AgentsSettings.tsx`; the tabs are `CliTabs.tsx`, as Research's are.
 */

type ModelEffort = { model: string; effort: string };
type EngineJob = "titles" | "auditor" | "proxy";
type AgentModels = Record<EngineJob, Record<string, ModelEffort>>;

const EMPTY: AgentModels = { titles: {}, auditor: {}, proxy: {} };
const DEFAULT = "default";

const ENGINE_JOBS: { job: EngineJob; label: string; description: string }[] = [
  {
    job: "titles",
    label: "Titles and prompt reader",
    description: "The engine's titles, and the reading of each prompt for its topic before the agent sees it.",
  },
  {
    job: "auditor",
    label: "Auditor and Insi",
    description: "Reads each changed file and raises what it finds; its checker and Insi run on the same model.",
  },
  { job: "proxy", label: "Proxy", description: "Reviews the cards the agents send you, and answers for you where you allowed it." },
];

/** A catalog entry's CLI id, as the engine stores it. */
const cliId = (model: { id: string; nativeId?: string }) => model.nativeId ?? model.id;

function readModels(value: unknown): AgentModels {
  const out: AgentModels = { titles: {}, auditor: {}, proxy: {} };
  const rec = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  for (const job of ["titles", "auditor", "proxy"] as const) {
    const map = rec[job] && typeof rec[job] === "object" ? (rec[job] as Record<string, unknown>) : {};
    for (const [agent, entry] of Object.entries(map)) {
      const e = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
      out[job][agent] = { model: typeof e.model === "string" ? e.model : "", effort: typeof e.effort === "string" ? e.effort : "" };
    }
  }
  return out;
}

/** One engine job's model and effort on `cli`. */
function EngineJobRow({
  cli,
  job,
  label,
  description,
  models,
  onSave,
}: {
  cli: HarnessId;
  job: EngineJob;
  label: string;
  description: string;
  models: AgentModels;
  onSave: (job: EngineJob, agent: string, next: ModelEffort) => void;
}) {
  const agent = engineAgent(cli);
  const chosen = models[job][agent] ?? { model: "", effort: "" };
  const list = modelsFor(cli);
  const listed = list.find((model) => cliId(model) === chosen.model);
  // The local model thinks more or less by its effort (`LOCAL_EFFORTS`); a CLI's model offers its own levels.
  const efforts =
    cli === LOCAL_TAB
      ? [{ value: DEFAULT, label: "Model default" }, ...LOCAL_EFFORTS]
      : jobEffortOptions(cli, listed?.id ?? "", chosen.effort);
  const note = cli === LOCAL_TAB && list.length === 0 ? " No local model is installed on this machine yet." : "";
  // A CLI that is not installed keeps its tab and says its models are not available (the owner, 2026-11-20).
  if (!tabAvailable(cli)) {
    return (
      <Row id={`job-model-${job}`} label={label} description={`${description} ${notAvailable(cli)}`}>
        <Select label={`${label} model on ${HARNESS_TITLE[cli]}`} value="default" options={NOT_AVAILABLE_OPTIONS} onChange={() => undefined} />
      </Row>
    );
  }
  return (
    <Row id={`job-model-${job}`} label={label} description={`${description}${note}`}>
      <Select
        label={`${label} model on ${HARNESS_TITLE[cli]}`}
        value={chosen.model || DEFAULT}
        onOpen={() => void refreshHarnessCatalogs([cli], { force: true })}
        options={[
          { value: DEFAULT, label: "Default for this job" },
          ...list.map((model) => ({ value: cliId(model), label: model.name })),
          ...(chosen.model && !listed ? [{ value: chosen.model, label: chosen.model }] : []),
        ]}
        onChange={(value) => onSave(job, agent, { model: value === DEFAULT ? "" : value, effort: chosen.effort })}
      />
      <Select
        label={`${label} effort on ${HARNESS_TITLE[cli]}`}
        value={chosen.effort || DEFAULT}
        options={efforts}
        onChange={(value) => onSave(job, agent, { model: chosen.model, effort: value === DEFAULT ? "" : value })}
      />
    </Row>
  );
}

/** Each CLI's engine job models, read once from the engine, and the save that keeps them there. */
function useEngineAgentModels(): {
  models: AgentModels | null;
  problem: string | null;
  saveEngine: (job: EngineJob, agent: string, next: ModelEffort) => void;
} {
  const [models, setModels] = useState<AgentModels | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    engineJson(ENGINE_API.settings.agentModels).then(
      (value) => alive && setModels(readModels(value)),
      (error: unknown) => alive && setProblem(error instanceof Error ? error.message : String(error)),
    );
    return () => {
      alive = false;
    };
  }, []);
  const saveEngine = (job: EngineJob, agent: string, next: ModelEffort) => {
    const current = models ?? EMPTY;
    const sent: AgentModels = { ...current, [job]: { ...current[job], [agent]: next } };
    setModels(sent);
    engineJson(ENGINE_API.settings.agentModels, { json: sent }).then(
      (saved) => setModels(readModels(saved)),
      (error: unknown) => setProblem(error instanceof Error ? error.message : String(error)),
    );
  };
  return { models, problem, saveEngine };
}

/**
 * ONE ENGINE JOB'S MODELS, SHOWN, NOT CHOSEN (the owner, 2026-11-20: the model is set in Settings only; the job's own
 * page in Automations just shows the model name). Each installed CLI with the model it runs this job on, and where to
 * change it. Shown by the auditor, proxy and background jobs panels (`automations/ui/builtin`).
 */
export function JobModelSummary({ job }: { job: EngineJob }) {
  useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  const tabs = useInstalledClis();
  const { models, problem } = useEngineAgentModels();
  const installed = tabs.filter((tab): tab is HarnessId => tab !== MANTHAN_TAB && tab !== LOCAL_TAB && tabAvailable(tab));
  const nameOf = (cli: HarnessId) => {
    const chosen = models?.[job][engineAgent(cli)]?.model ?? "";
    if (!chosen) return "default";
    return modelsFor(cli).find((model) => cliId(model) === chosen)?.name ?? chosen;
  };
  const line = problem
    ? problem
    : !models
      ? "Asking the memory engine…"
      : installed.length === 0
        ? "No agent CLI is installed."
        : installed.map((cli) => `${HARNESS_TITLE[cli]}: ${nameOf(cli)}`).join(" · ");
  return (
    <div className="px-1 text-[12px]">
      <p className="text-content/60">{line}</p>
      <p className="mt-1 text-[11px] text-content/40">
        It runs on the agent you work with. Each agent's model is set in Settings › Agents › Job models.
      </p>
    </div>
  );
}

export function AgentModelsSettings() {
  useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  useSyncExternalStore(subscribeBackgroundModel, backgroundModelSnapshot, backgroundModelSnapshot);
  const tabs = useInstalledClis();
  const [tab, showTab] = useShownCli("job-models", tabs);
  // Manthan's tab has no models until its API is added; every other tab is an agent.
  const cli = tab && tab !== MANTHAN_TAB ? tab : null;
  const { models, problem, saveEngine } = useEngineAgentModels();
  useEffect(() => {
    if (cli) void refreshHarnessCatalogs([cli]);
  }, [cli]);

  const background = cli ? backgroundModelFor(cli) : undefined;
  const backgroundList = cli ? modelsFor(cli) : [];
  return (
    <Group
      title="Job models"
      description="Each agent CLI keeps its own model for each job. A job runs on the agent you work with and uses that agent's choice here."
    >
      <CliTabsRow
        id="job-models-cli"
        label="Agent"
        description="The CLI whose models to set. Only the CLIs installed here are shown."
        clis={tabs}
        shown={tab}
        onShow={showTab}
      />
      {tab === MANTHAN_TAB ? (
        <Row id="job-model-manthan" label="Manthan" description={MANTHAN_PENDING}>
          {null}
        </Row>
      ) : null}
      {cli ? (
        <>
          <Row
            id="job-model-background"
            label="Background jobs"
            description="Session titles, branch names, commit messages and pull request text."
          >
            {tabAvailable(cli) ? (
              <Select
                label={`Background jobs model on ${HARNESS_TITLE[cli]}`}
                value={background ?? DEFAULT}
                onOpen={() => void refreshHarnessCatalogs([cli], { force: true })}
                options={[
                  { value: DEFAULT, label: "Agent's quick model" },
                  ...backgroundList.map((model) => ({ value: model.id, label: model.name })),
                  ...(background && !backgroundList.some((model) => model.id === background) ? [{ value: background, label: background }] : []),
                ]}
                onChange={(value) => saveBackgroundModelFor(cli, value === DEFAULT ? null : value)}
              />
            ) : (
              <Select label={`Background jobs model on ${HARNESS_TITLE[cli]}`} value="default" options={NOT_AVAILABLE_OPTIONS} onChange={() => undefined} />
            )}
          </Row>
          {models ? (
            ENGINE_JOBS.map((row) => (
              <EngineJobRow key={`${cli}-${row.job}`} cli={cli} job={row.job} label={row.label} description={row.description} models={models} onSave={saveEngine} />
            ))
          ) : (
            // Under the first engine row's id, so the settings search finds the place before the engine answers.
            <Row id="job-model-titles" label="Titles and prompt reader" description={problem ?? "Asking the memory engine for each agent's models…"}>
              {null}
            </Row>
          )}
        </>
      ) : null}
    </Group>
  );
}
