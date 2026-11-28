// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState, useSyncExternalStore } from "react";
import { ENGINE_API } from "../../../config/engineApi";
import {
  backgroundCatalogModel,
  backgroundEffortFor,
  incodeEffortLevels,
  lowestEffort,
} from "../../../integrations/harness/core/backgroundEffort";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import { engineAgent } from "../../automations/model/builtinSetups";
import { engineJson } from "../../memory/model/memoryEngine";
import { getModelSnapshot, modelsFor, subscribeModels } from "../../sessions/model/models";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import {
  backgroundModelFor,
  backgroundModelSnapshot,
  saveBackgroundEffortFor,
  saveBackgroundModelFor,
  savedBackgroundEffort,
  subscribeBackgroundModel,
} from "../model/backgroundModel";
import {
  CliTabsRow,
  LOCAL_TAB,
  MANTHAN_PENDING,
  MANTHAN_TAB,
  MODEL_CLIS,
  NOT_AVAILABLE_OPTIONS,
  notAvailable,
  tabAvailable,
  useInstalledClis,
  useShownCli,
} from "./CliTabs";
import {
  apiSourcesSnapshot,
  isApiSource,
  refreshApiSources,
  subscribeApiSources,
  type ApiSource,
} from "../model/apiSources";
import { resolvedModelName } from "../model/resolvedDefaults";
import { BackgroundEffortSelect } from "./JobModelRow";
import { Group, Row, Select } from "./settingsControls";
import { ActiveCliNote, activeCliWords } from "./ActiveCliNote";
import { useActiveCli, useActiveModel } from "../../providers/model/activeCli";
import { apiLevelModel, incodeRunsOn, routeOf, type ModelLevel } from "../../providers/model/apiServiceTiers";
import { resolveSpecModel } from "../../../integrations/harness/core/modelNewest";
import { watchman } from "../../../../src-tauri/memory-engine.json";

/*
 * SETTINGS › AGENTS › JOB MODELS (the owner, 2026-11-20: "every place we have a model needs all four the same way, as
 * the orchestrator"): a tab per installed agent CLI, and under it that CLI's model (and effort) for each job. A job runs
 * on the CLI the user works with (the project's agent, else the one installed) and takes that CLI's choice here; a CLI
 * with none runs the job's own default. The main choice is here, not in each job's own panel.
 *   - Background jobs: Watchman's session titles, branch names, commit and PR text, kept on this machine
 *     (`backgroundModel.ts` backgroundModelFor and savedBackgroundEffort, read by `textHarness.ts` pickBackgroundText).
 *     SPEC CHANGED (owner 2026-11-20: every model setting has model and effort; a background job defaults to the
 *     LOWEST effort): each also has the effort picker, and the effort reaches the CLI (`backgroundEffort.ts`).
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

/** What each engine job is called in "<job> follows <CLI>" (`ActiveCliNote`). */
const JOB_WORDS: Record<EngineJob, string> = {
  titles: "The titles and the prompt reader",
  auditor: "The auditor and Insi",
  proxy: "The proxy, its research and its fact-checks",
};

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

/** A model id of `cli` by its catalog name, else the id itself. */
const modelName = (cli: HarnessId, id: string) => modelsFor(cli).find((model) => cliId(model) === id || model.id === id)?.name ?? id;

/** The level each engine job runs at (the owner's table, 2026-11-27: the proxy is the coder model). */
const JOB_LEVEL: Record<EngineJob, ModelLevel> = { titles: "background", auditor: "auditor", proxy: "coder" };

/**
 * `job`'s own default model on CLI `cli`, as the engine reads it (Inmem `providers/incode/models.rs` `cli_job_default`):
 * the auditor's first model, the proxy's, the titles' fallback, from the settings file; "" for none.
 */
function cliJobSpec(cli: HarnessId, job: EngineJob): string {
  const key = engineAgent(cli);
  const audit = watchman.audit_defaults as unknown as { models?: Record<string, string[]>; proxy_models?: Record<string, string[]> };
  const titles = (watchman.title_model_default as unknown as { fallback?: Record<string, string> }).fallback ?? {};
  const named = (map: Record<string, string[]> | undefined) => map?.[cli]?.[0] ?? map?.[key]?.[0] ?? "";
  if (job === "auditor") return named(audit.models);
  if (job === "proxy") return named(audit.proxy_models);
  return titles[cli] ?? titles[key] ?? "";
}

/**
 * The name of the model an API service runs `job` on when none is pinned: its level's model (the owner's table, a router's
 * company named by its main model), else its main model; never a phrase.
 */
function apiJobDefaultName(source: ApiSource, job: EngineJob): string {
  const main = source.models[0]?.value ?? "";
  const catalog = source.models.map((m) => ({ id: m.value, nativeId: m.value, harness: "incode" as const, name: m.label }));
  const value = apiLevelModel(routeOf(main), JOB_LEVEL[job], main, catalog);
  return source.models.find((m) => m.value === value)?.label ?? source.models[0]?.label ?? source.title;
}

/** The name of the model `spec` resolves to on `cli`, else the spec as it is. */
const specName = (cli: HarnessId, spec: string) =>
  spec ? (resolveSpecModel(cli, spec, modelsFor(cli))?.name ?? modelName(cli, spec)) : resolvedModelName(modelsFor(cli), "", "Auto");

/**
 * WHAT A JOB ROW WITH NO MODEL PINNED RUNS ON, BY ITS NAME ALONE (the owner, 2026-11-27: "just show the model name"), the
 * engine's rule (Inmem `providers/incode/models.rs` `job_model_in`): on Incode working on an API service, that service's
 * model at the job's level (the owner's table, `apiServiceTiers.ts`); on Incode following a CLI, that CLI's pin for the
 * job, else the job's default there; on a CLI, the job's own default on it. Exported for the tests.
 */
export function followLabel(
  cli: HarnessId,
  job: EngineJob,
  models: AgentModels,
  active: HarnessId | null,
  picked: string | null,
): string {
  if (cli !== "incode") return specName(cli, cliJobSpec(cli, job));
  const on = incodeRunsOn(active, picked, tabAvailable);
  if (!on) return "No agent CLI Incode can run is installed";
  if (!on.cli) {
    const source = apiSourcesSnapshot().find((s) => s.models.some((m) => routeOf(m.value) === on.route));
    const pinnedApi = source ? (models[job][source.key]?.model ?? "") : "";
    if (pinnedApi) {
      const hit = source?.models.find((m) => m.value === pinnedApi);
      return hit?.label ?? modelName("incode", pinnedApi);
    }
    const catalog = source?.models.length
      ? source.models.map((m) => ({ id: m.value, nativeId: m.value, harness: "incode" as const, name: m.label }))
      : modelsFor("incode");
    const value = apiLevelModel(on.route, JOB_LEVEL[job], on.picked, catalog);
    const hit = source?.models.find((m) => m.value === value);
    return hit?.label ?? modelName("incode", value || on.picked);
  }
  const pinned = models[job][engineAgent(on.cli)]?.model ?? "";
  return pinned ? modelName(on.cli, pinned) : specName(on.cli, cliJobSpec(on.cli, job));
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
  const active = useActiveCli();
  const picked = useActiveModel();
  const listed = list.find((model) => cliId(model) === chosen.model);
  const note = cli === LOCAL_TAB && list.length === 0 ? " No local model is installed on this machine yet." : "";
  // A CLI that is not installed keeps its tab and says its models are not available (the owner, 2026-11-20).
  if (!tabAvailable(cli)) {
    return (
      <Row id={`job-model-${job}`} label={label} description={`${description} ${notAvailable(cli)}`}>
        <Select label={`${label} model on ${HARNESS_TITLE[cli]}`} value="default" options={NOT_AVAILABLE_OPTIONS} onChange={() => undefined} />
        <Select label={`${label} effort on ${HARNESS_TITLE[cli]}`} value="default" options={NOT_AVAILABLE_OPTIONS} onChange={() => undefined} />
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
          // With none pinned the job follows the model in use, shown by name, never the word "default" (`followLabel`);
          // any model below pins it.
          { value: DEFAULT, label: followLabel(cli, job, models, active, picked) },
          ...list.map((model) => ({ value: cliId(model), label: model.name })),
          ...(chosen.model && !listed ? [{ value: chosen.model, label: chosen.model }] : []),
        ]}
        onChange={(value) => {
          const model = value === DEFAULT ? "" : value;
          // The effort stays when the new model offers it, else the lowest it offers (a job runs at the lowest).
          const catalogId = list.find((entry) => cliId(entry) === model)?.id;
          onSave(job, agent, { model, effort: backgroundEffortFor(cli, catalogId, chosen.effort || null) ?? "" });
        }}
      />
      <BackgroundEffortSelect
        label={`${label} effort on ${HARNESS_TITLE[cli]}`}
        harness={cli}
        modelId={listed?.id ?? ""}
        saved={chosen.effort}
        onChange={(effort) => onSave(job, agent, { model: chosen.model, effort })}
      />
    </Row>
  );
}

/**
 * One engine job's model on an API source run through Incode (the owner, 2026-11-26: Z.ai, OpenRouter, the Anthropic
 * API and Manthan keep their own model for every job). Saved under the source's engine name (`api:<heading>`); the
 * engine starts a run there on it when the fallback takes the job to that source (Inmem `cli_fallback::model_steps`).
 */
function ApiJobRow({
  source,
  job,
  label,
  description,
  models,
  onSave,
}: {
  source: ApiSource;
  job: EngineJob;
  label: string;
  description: string;
  models: AgentModels;
  onSave: (job: EngineJob, agent: string, next: ModelEffort) => void;
}) {
  const saved = models[job][source.key] ?? { model: "", effort: "" };
  const chosen = saved.model;
  const listed = source.models.some((m) => m.value === chosen);
  // Incode's own levels: it passes the level to the service on the job's run (`backgroundEffort.ts` incodeEffortLevels).
  const levels = incodeEffortLevels();
  const effort = saved.effort && levels.includes(saved.effort) ? saved.effort : (lowestEffort(levels) ?? "");
  return (
    <Row id={`job-model-${job}`} label={label} description={description}>
      <Select
        label={`${label} model on ${source.title}`}
        value={chosen || DEFAULT}
        onOpen={() => void refreshApiSources()}
        options={[
          // With none chosen the service runs the job at its level (the owner's table; the engine's `source_tiers`), by name.
          { value: DEFAULT, label: apiJobDefaultName(source, job) },
          ...source.models.map((m) => ({ value: m.value, label: m.label, ...(m.group ? { group: m.group } : {}) })),
          ...(chosen && !listed ? [{ value: chosen, label: chosen }] : []),
        ]}
        onChange={(value) => onSave(job, source.key, { model: value === DEFAULT ? "" : value, effort: saved.effort })}
      />
      {/* Every place an agent runs has its high/low (the owner, 2026-11-27); a job runs at the lowest unless one is picked. */}
      <Select
        label={`${label} effort on ${source.title}`}
        value={effort || DEFAULT}
        options={
          levels.length > 0
            ? levels.map((level) => ({ value: level, label: level[0]!.toUpperCase() + level.slice(1) }))
            : [{ value: DEFAULT, label: "Incode's levels are not read yet" }]
        }
        onChange={(value) => onSave(job, source.key, { model: saved.model, effort: value === DEFAULT ? "" : value })}
      />
    </Row>
  );
}

/** Each CLI's engine job models, read once from the engine, and the save that keeps them there. */
function useEngineAgentModels(): {
  models: AgentModels | null;
  problem: string | null;
  saveEngine: (job: EngineJob, agent: string, next: ModelEffort) => void;
  replaceEngine: (sent: AgentModels) => void;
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
  const replaceEngine = (sent: AgentModels) => {
    setModels(sent);
    engineJson(ENGINE_API.settings.agentModels, { json: sent }).then(
      (saved) => {
        setModels(readModels(saved));
        if (typeof window !== "undefined") window.dispatchEvent(new Event("watchman:agent-models-changed"));
      },
      (error: unknown) => setProblem(error instanceof Error ? error.message : String(error)),
    );
  };
  const saveEngine = (job: EngineJob, agent: string, next: ModelEffort) => {
    const current = models ?? EMPTY;
    replaceEngine({ ...current, [job]: { ...current[job], [agent]: next } });
  };
  return { models, problem, saveEngine, replaceEngine };
}

/**
 * The engine's job models with every installed CLI's empty effort filled with the LOWEST its model offers (the owner,
 * 2026-11-20: every background job defaults to the lowest effort; the engine runs the model's own default when none is
 * kept, so the default is written once). An effort already kept is never changed; a CLI whose model takes none (Copilot's
 * Auto) keeps none. The API services (`apiKeys`, their engine names) take the lowest of Incode's levels, which Incode
 * passes on (the owner, 2026-11-27). Returns `models` itself when nothing was missing. Called by `AgentModelsSettings`
 * when the lists load.
 */
export function withLowEfforts(models: AgentModels, clis: readonly HarnessId[], apiKeys: readonly string[] = []): AgentModels {
  let changed = false;
  const next: AgentModels = { titles: { ...models.titles }, auditor: { ...models.auditor }, proxy: { ...models.proxy } };
  const apiLevel = apiKeys.length > 0 ? lowestEffort(incodeEffortLevels()) : null;
  for (const job of ["titles", "auditor", "proxy"] as const) {
    for (const cli of clis) {
      const agent = engineAgent(cli);
      const entry = next[job][agent] ?? { model: "", effort: "" };
      if (entry.effort) continue;
      const catalogId = modelsFor(cli).find((model) => cliId(model) === entry.model)?.id;
      const level = backgroundEffortFor(cli, catalogId, null);
      if (!level) continue;
      next[job][agent] = { model: entry.model, effort: level };
      changed = true;
    }
    for (const key of apiLevel ? apiKeys : []) {
      const entry = next[job][key] ?? { model: "", effort: "" };
      if (entry.effort) continue;
      next[job][key] = { model: entry.model, effort: apiLevel! };
      changed = true;
    }
  }
  return changed ? next : models;
}

/**
 * ONE ENGINE JOB'S MODELS, SHOWN, NOT CHOSEN (the owner, 2026-11-20: the model is set in Settings only; the job's own
 * page in Automations just shows the model name). Each installed CLI with the model it runs this job on, and where to
 * change it. Shown by the auditor, proxy and background jobs panels (`automations/ui/builtin`).
 */
export function JobModelSummary({ job }: { job: EngineJob }) {
  useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  const apiSources = useSyncExternalStore(subscribeApiSources, apiSourcesSnapshot, apiSourcesSnapshot);
  const tabs = useInstalledClis();
  const { models, problem } = useEngineAgentModels();
  const installed = tabs.filter((tab): tab is HarnessId => tab !== MANTHAN_TAB && tab !== LOCAL_TAB && tabAvailable(tab));
  const active = useActiveCli();
  const picked = useActiveModel();
  const nameOf = (cli: HarnessId) => {
    const chosen = models?.[job][engineAgent(cli)]?.model ?? "";
    // Nothing pinned: what it follows, by name (`followLabel`).
    if (!chosen && models) return followLabel(cli, job, models, active, picked);
    if (!chosen) return resolvedModelName(modelsFor(cli), "", "Auto");
    return modelName(cli, chosen);
  };
  const apiNameOf = (source: ApiSource) => {
    const chosen = models?.[job][source.key]?.model ?? "";
    if (!chosen) return apiJobDefaultName(source, job);
    return source.models.find((m) => m.value === chosen)?.label ?? chosen;
  };
  const entries = [
    ...installed.map((cli) => `${HARNESS_TITLE[cli]}: ${nameOf(cli)}`),
    ...apiSources.map((source) => `${source.title}: ${apiNameOf(source)}`),
  ];
  const line = problem
    ? problem
    : !models
      ? "Asking the memory engine…"
      : entries.length === 0
        ? "No agent CLI or API service is configured."
        : entries.join(" · ");
  return (
    <div className="px-1 text-[12px]">
      <p className="text-content/60">{line}</p>
      <div className="mt-1 text-[11px] text-content/40">
        <ActiveCliNote what={JOB_WORDS[job]} />
        <p className="mt-1">Each agent's model is set in Settings › Agents › Background.</p>
      </div>
    </div>
  );
}

export function AgentModelsSettings() {
  useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  useSyncExternalStore(subscribeBackgroundModel, backgroundModelSnapshot, backgroundModelSnapshot);
  // The agent CLIs, then the API sources run through Incode (the owner, 2026-11-26).
  const tabs = useInstalledClis(MODEL_CLIS, true);
  const apiSources = useSyncExternalStore(subscribeApiSources, apiSourcesSnapshot, apiSourcesSnapshot);
  // The tab opens on the CLI every job follows (`activeCli.ts`) until the owner opens another.
  const activeAgent = useActiveCli();
  const activeName = activeAgent ? HARNESS_TITLE[activeAgent] : null;
  const [tab, showTab] = useShownCli("job-models", tabs, activeAgent);
  // Manthan's tab has no models until its API is added; an API source's tab lists its models; every other tab is an agent.
  const apiSource = tab && isApiSource(tab) ? (apiSources.find((s) => s.key === tab) ?? null) : null;
  const cli = tab && tab !== MANTHAN_TAB && !isApiSource(tab) ? tab : null;
  const { models, problem, saveEngine, replaceEngine } = useEngineAgentModels();
  useEffect(() => {
    if (cli) void refreshHarnessCatalogs([cli]);
  }, [cli]);
  // Every installed CLI's engine job runs at the lowest effort unless one is kept: written once, as the catalogs arrive.
  const catalogs = useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  const installedClis = tabs.filter((entry): entry is HarnessId => entry !== MANTHAN_TAB && !isApiSource(entry) && tabAvailable(entry));
  const installedKey = installedClis.join(",");
  const apiKeys = apiSources.map((source) => source.key).join(",");
  useEffect(() => {
    if (!models) return;
    const filled = withLowEfforts(
      models,
      installedKey ? (installedKey.split(",") as HarnessId[]) : [],
      apiKeys ? apiKeys.split(",") : [],
    );
    if (filled !== models) replaceEngine(filled);
    // `replaceEngine` is new each render; the lists, the catalogs, the installed CLIs and the API services are what can
    // change the result.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, catalogs, installedKey, apiKeys]);

  const background = cli ? backgroundModelFor(cli) : undefined;
  const backgroundEffort = cli ? savedBackgroundEffort(cli) : undefined;
  const backgroundList = cli ? modelsFor(cli) : [];
  return (
    // Its own tab, Background (the owner, 2026-11-27): the explanation lives in the tooltip, not as text on the page.
    <Group
      title="Background jobs"
      description={`${activeCliWords("Every background job", activeName)} Each job runs at its own level there (titles fast, the proxy at the coder model, the auditor and Insi at the strongest); a model picked on a row is kept for that job.`}
    >
      <CliTabsRow
        id="job-models-cli"
        label="Background"
        description="The agent or API service whose background models to set. Only the ones installed or with a key here are shown."
        clis={tabs}
        shown={tab}
        onShow={showTab}
      />
      {tab === MANTHAN_TAB ? (
        <Row id="job-model-manthan" label="Manthan" description={MANTHAN_PENDING}>
          {null}
        </Row>
      ) : null}
      {apiSource ? (
        <>
          <Row
            id="job-model-api"
            label={apiSource.title}
            description="Run through Incode with its own tools and guards. A job comes here when every agent CLI is out, and goes back to the CLIs when this is out too. Watchman's own background jobs stay on the agent CLIs."
          >
            {null}
          </Row>
          {models
            ? ENGINE_JOBS.map((row) => (
                <ApiJobRow key={`${apiSource.key}-${row.job}`} source={apiSource} job={row.job} label={row.label} description={row.description} models={models} onSave={saveEngine} />
              ))
            : null}
        </>
      ) : null}
      {cli ? (
        <>
          <Row
            id="job-model-background"
            label="Background jobs"
            description="Session titles, branch names, commit messages and pull request text."
          >
            {tabAvailable(cli) ? (
              <>
                <Select
                  label={`Background jobs model on ${HARNESS_TITLE[cli]}`}
                  value={background ?? DEFAULT}
                  onOpen={() => void refreshHarnessCatalogs([cli], { force: true })}
                  options={[
                    // The quick model these jobs run on when none is chosen, by name (`backgroundEffort.ts`
                    // backgroundCatalogModel, the same reading the run makes), never a phrase.
                    // The model's name only (the owner, 2026-11-27): the quick model, else the list's first, else Auto,
                    // the fallback an agent with no model list of its own runs (Copilot on a free account).
                    { value: DEFAULT, label: backgroundCatalogModel(cli)?.name ?? modelsFor(cli)[0]?.name ?? "Auto" },
                    ...backgroundList.map((model) => ({ value: model.id, label: model.name })),
                    ...(background && !backgroundList.some((model) => model.id === background) ? [{ value: background, label: background }] : []),
                  ]}
                  onChange={(value) => saveBackgroundModelFor(cli, value === DEFAULT ? null : value)}
                />
                <BackgroundEffortSelect
                  label={`Background jobs effort on ${HARNESS_TITLE[cli]}`}
                  harness={cli}
                  modelId={background ?? ""}
                  saved={backgroundEffort ?? ""}
                  onChange={(effort) => saveBackgroundEffortFor(cli, effort || null)}
                />
              </>
            ) : (
              <>
                <Select label={`Background jobs model on ${HARNESS_TITLE[cli]}`} value="default" options={NOT_AVAILABLE_OPTIONS} onChange={() => undefined} />
                <Select label={`Background jobs effort on ${HARNESS_TITLE[cli]}`} value="default" options={NOT_AVAILABLE_OPTIONS} onChange={() => undefined} />
              </>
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
