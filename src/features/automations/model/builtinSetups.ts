// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import { modelsFor, nativeModelId, resolveModel, settingsDefaultModelId } from "../../sessions/model/models";
import { sameProject } from "../../memory/model/proxy";
import { titleModelDefault } from "../../settings/model/backgroundModel";
import { resolveSpecModel } from "../../../integrations/harness/core/modelNewest";
import { jobsModel, jobsOn, type AuditState, type JobsRunsOn, type JobsState } from "../../memory/model/backgroundAgents";
import { isHarnessAvailable } from "../../../integrations/harness/core/availabilityState";
import { apiSourcesSnapshot } from "../../settings/model/apiSources";

/*
 * The Incord built-ins (proxy, auditor, background jobs) the user has CREATED
 * from Watchman. Written only once a Create has been saved to the engine, so
 * the Automations list can show them without asking the engine anything; until
 * then there is nothing here and nothing connects.
 */

export type BuiltinSetupKind = "proxy" | "auditor" | "jobs";

export interface BuiltinSetup {
  kind: BuiltinSetupKind;
  /** The project's folder; empty for background jobs, which cover every project. */
  project: string;
  harness: HarnessId;
  /** Watchman's model id, as the model picker holds it. */
  model: string;
  modelSettings: Record<string, string>;
  enabled: boolean;
  /** The card's trigger line, as last saved. */
  trigger: string;
  /**
   * The proxy only: what its web research and fact-checks run on, as the engine reports it (`ProxyRunsOn.research`): another
   * agent than the reviews' when the picked one cannot be kept from reading files. `null`: no installed agent can run them.
   * Absent where the engine did not say. Never stored: it is read from the engine each time.
   */
  web?: { harness: HarnessId; model: string } | null;
}

const STORAGE_KEY = "watchman.automations.builtins.v1";
const CHANGE_EVENT = "watchman:builtin-setups";

/** The agent CLIs the Incord engine can run its built-ins on. */
// Copilot since 2026-11-20: the engine runs it as it runs the others (Inmem `providers::copilot::cli`). Incode too (Inmem
// `providers::incode::cli`, its jobs follow it as the active CLI): its list holds every CLI's models and every API
// service's with a saved key, so the proxy's chat offers them all (the owner, 2026-11-27).
export const ENGINE_HARNESSES: readonly HarnessId[] = ["claude", "codex", "antigravity", "copilot", "incode"];

/**
 * What the title job can run on: those CLIs, or the engine's own model on this
 * PC (`local`, the engine's agent `engine` — `inmem`
 * title_job.rs) — enough for one-line titles, offline, with nothing billed.
 * The proxy and the auditor read files and reason at length, so they keep the CLIs.
 */
export const JOBS_HARNESSES: readonly HarnessId[] = [...ENGINE_HARNESSES, "local"];

const ENGINE_AGENT: Partial<Record<HarnessId, string>> = { antigravity: "agy", local: "engine" };

/** The engine's name for a harness's CLI. */
export const engineAgent = (harness: HarnessId) => ENGINE_AGENT[harness] ?? harness;

/** The model as the CLI's --model flag takes it; the engine passes it through. */
export const engineModel = (model: string) => (model ? nativeModelId(model) : "");

export const setupKey = (setup: Pick<BuiltinSetup, "kind" | "project">) =>
  `${setup.kind}:${setup.project}`;

function isSetup(value: unknown): value is BuiltinSetup {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    (v.kind === "proxy" || v.kind === "auditor" || v.kind === "jobs") &&
    typeof v.project === "string" &&
    typeof v.harness === "string" &&
    typeof v.model === "string" &&
    typeof v.enabled === "boolean" &&
    typeof v.trigger === "string"
  );
}

export function loadBuiltinSetups(): BuiltinSetup[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter(isSetup).map((s) => ({ ...s, modelSettings: s.modelSettings ?? {} }))
      : [];
  } catch {
    return [];
  }
}

function store(setups: BuiltinSetup[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(setups));
  } catch {
    // Storage unavailable: the engine still holds the setup.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Records a setup the engine has accepted, replacing any earlier record of it. */
export function recordBuiltinSetup(setup: BuiltinSetup) {
  const others = loadBuiltinSetups().filter((s) => setupKey(s) !== setupKey(setup));
  store([...others, setup]);
}

/** Updates every record of one kind, for a setting the engine keeps once for all projects. */
export function updateBuiltinKind(kind: BuiltinSetupKind, patch: Partial<BuiltinSetup>) {
  store(loadBuiltinSetups().map((s) => (s.kind === kind ? { ...s, ...patch } : s)));
}

export function forgetBuiltinSetup(kind: BuiltinSetupKind, project: string) {
  store(loadBuiltinSetups().filter((s) => setupKey(s) !== setupKey({ kind, project })));
}

/** Drop every project-scoped built-in setup (proxy, auditor) tied to a removed project folder. */
export function forgetProjectBuiltinSetups(project: string) {
  store(
    loadBuiltinSetups().filter(
      (s) => s.kind === "jobs" || !s.project || !sameProject(s.project, project),
    ),
  );
}

export function findBuiltinSetup(kind: BuiltinSetupKind, project: string) {
  return loadBuiltinSetups().find((s) => setupKey(s) === setupKey({ kind, project })) ?? null;
}

/** The harness an engine agent name runs on; an agent Watchman cannot drive shows as the first engine CLI. */
export function harnessForAgent(agent: string, among: readonly HarnessId[] = ENGINE_HARNESSES): HarnessId {
  return among.find((harness) => engineAgent(harness) === agent) ?? among[0]!;
}

/**
 * The picker's choice for what the engine has a built-in set to, for a
 * machine with no record of its own: the harness, and the catalogue model the
 * engine's model name is — its native id, or a name the live list resolves
 * (`opus`, `newest:<family>`, as the engine stores them) — else that harness's
 * default.
 */
export function engineChoice(
  agent: string,
  model: string,
  among: readonly HarnessId[] = ENGINE_HARNESSES,
): { harness: HarnessId; model: string } {
  const harness = harnessForAgent(agent, among);
  const list = modelsFor(harness);
  const known = list.find((m) => nativeModelId(m) === model) ?? (model ? resolveSpecModel(harness, model, list) : null);
  return { harness, model: known?.id ?? settingsDefaultModelId(harness) };
}

/** `engineChoice` for the title job, which may also run on the engine's own model. */
export const jobsChoice = (agent: string, model: string) => engineChoice(agent, model, JOBS_HARNESSES);

/**
 * What the title job starts on, and what Reset puts back: the title job's default,
 * the engine's own local model on this machine (memory-engine.json
 * `watchman.title_model_default`, read by `backgroundModel.ts`
 * titleModelDefault; titles only, the owner, 2026-11-10), as `label` says it. Null where the settings name none or
 * name one the title job cannot run on (`JOBS_HARNESSES`); the panel then keeps its own
 * starting model. Called by `ui/builtin/BackgroundJobsPanel.tsx`.
 */
export function jobsDefaultChoice(): { harness: HarnessId; model: string; label: string } | null {
  const model = titleModelDefault();
  // Only where the engine can run it now: on a machine without the local model (the owner's 8 GB
  // Mac, 2026-11-12) the default is never named, before the engine has answered or when it says nothing.
  return model && JOBS_HARNESSES.includes(model.harness) && isHarnessAvailable(model.harness) ? model : null;
}

/** The agents the engine writes titles on, as the screens name them: each on its model from the live list. */
function agentsOf(runsOn: JobsRunsOn) {
  return runsOn.agents.map(({ agent, model, effort }) => {
    const harness = harnessForAgent(agent, JOBS_HARNESSES);
    const found = model ? resolveSpecModel(harness, model, modelsFor(harness)) : null;
    const apiLabel =
      !found && harness === "incode" && model
        ? apiSourcesSnapshot()
            .flatMap((s) => s.models)
            .find((m) => m.value === model)?.label
        : undefined;
    const name = found?.name ?? apiLabel ?? `${agent} on ${model || "its own model"}`;
    return {
      harness,
      id: found?.id ?? (model || settingsDefaultModelId(harness)),
      text: `${name}${effort ? ` at ${effort} effort` : ""}`,
    };
  });
}

/**
 * What the engine says titles are written on (`runsOn`, `title_job.rs` runs_on), in words for a
 * screen: the agents it uses, each on the model its live list names, or its own local model by the
 * name the settings file gives it, only where the engine says it runs it. Null when the engine
 * said nothing or said it is the owner's saved choice: the screen then claims no model. Called by
 * `settings/ui/BackgroundModelSetting.tsx`.
 */
export function titlesRunOn(runsOn: JobsRunsOn | null): string | null {
  if (!runsOn) return null;
  const agents = runsOn.agents.length > 0 ? `your agents, each on its cheapest model: ${agentsOf(runsOn).map((a) => a.text).join(", then ")}` : null;
  const local = titleModelDefault()?.label ?? "the engine's own model";
  switch (runsOn.kind) {
    case "agents":
      return agents;
    case "engine":
      return local;
    case "engine_then_agents":
      return agents ? `${local}, then ${agents}` : local;
    case "skip":
      return "no model: the title job is off";
    default:
      return null;
  }
}

/**
 * The title job's automatic choice as the engine runs it (`runsOn`, `title_job.rs` runs_on):
 * where the engine writes titles on the agent CLIs alone (a machine under 10 GB never has the
 * Mini LLM, the owner, 2026-11-11), the first of them on its cheapest model, the newest of its
 * family in the live list (`resolveSpecModel`), with every agent named in `label` in the order
 * the engine asks them; `automatic` marks it, so saving it keeps the engine's own choice
 * (`agent: engine`) and its fallback from one agent to the next. Anywhere else the settings
 * file's default (`jobsDefaultChoice`). Called by `ui/builtin/BackgroundJobsPanel.tsx`.
 */
export function jobsAutomaticChoice(
  runsOn: JobsRunsOn | null,
): { harness: HarnessId; model: string; label: string; automatic: boolean } | null {
  if (runsOn?.kind !== "agents" || runsOn.agents.length === 0) {
    // The engine says it runs its own model: that is named without asking the CLI probe again.
    const engineRuns = runsOn?.kind === "engine" || runsOn?.kind === "engine_then_agents";
    const model = titleModelDefault();
    const fallback = engineRuns && model && JOBS_HARNESSES.includes(model.harness) ? model : jobsDefaultChoice();
    return fallback ? { ...fallback, automatic: false } : null;
  }
  const named = agentsOf(runsOn);
  const first = named[0]!;
  return {
    harness: first.harness,
    model: first.id,
    label: `your agents, each on its cheapest model: ${named.map((n) => n.text).join(", then ")} (the engine has no local model on this machine)`,
    automatic: true,
  };
}

/** One briefed project's proxy as the engine keeps it: its own switch, mode and model. */
export interface EngineProxyProject {
  project: string;
  on: boolean;
  trigger: string;
  agent: string;
  model: string;
  /** `agent` and `model` are what the engine says the proxy RUNS ON (its `resolved`), shown over any record of this machine. */
  resolved?: boolean;
  /** What its web research and fact-checks start on (`ProxyRunsOn.research`); `null`: no agent can; absent: not said. */
  research?: { agent: string; model: string } | null;
}

/**
 * What the Incord engine itself says is set up: the proxy's briefed projects,
 * each with its own setup; the auditor's folders, each switched on or off
 * under the one master switch (`on`) the engine keeps for all of them; and
 * the install-wide title job. `null` for a kind the engine could not be asked about.
 */
export interface EngineBuiltins {
  proxy: { projects: readonly EngineProxyProject[] } | null;
  auditor: {
    on: boolean;
    trigger: string;
    agent: string;
    model: string;
    folders: readonly string[];
    /** Folders whose auditor is switched off while `on` stays on for the rest. */
    off: readonly string[];
    /**
     * `agent` and `model` are what the engine resolved it runs on (its `resolved`): shown as they are, read-only,
     * over any record of this machine. False for an engine that only says what it stores.
     */
    resolved?: boolean;
  } | null;
  /** `runsOn`: what the engine says titles are written on; the row names that, not a model it cannot run. */
  jobs: { on: boolean; trigger: string; agent: string; model: string; runsOn?: JobsRunsOn | null; resolved?: boolean } | null;
}

/**
 * The background title job as the engine reports it (`GET /v1/memory/settings/jobs`): its resolved `{ agent, model }`
 * when the engine sends `resolved` (so an unpinned Incode or CLI job shows its own tier rather than a stale local record
 * or the catalog's first model), else the stored settings.
 */
export function engineJobs(state: JobsState, trigger = ""): NonNullable<EngineBuiltins["jobs"]> {
  const { settings, runsOn, resolved } = state;
  return {
    on: jobsOn(settings),
    trigger,
    agent: resolved?.agent ?? settings.agent,
    model: resolved?.model ?? jobsModel(settings),
    runsOn,
    resolved: resolved !== null,
  };
}

/**
 * The auditor as the engine reports it (`GET /v1/memory/settings/audit`): every folder it audits, those switched off
 * (paused, as the engine adds every registered project, the owner 2026-11-17), and the agent and model it runs on.
 * Those are the engine's `resolved` ones where it sends them (a blank choice is automatic there: the strongest
 * installed agent's top model), else the stored ones (an older engine). `trigger` is the card's line for the cadence.
 */
export function engineAuditor(state: AuditState, trigger = ""): NonNullable<EngineBuiltins["auditor"]> {
  const { settings, resolved } = state;
  return {
    on: settings.enabled,
    trigger,
    agent: resolved?.agent ?? settings.agent,
    model: resolved?.model ?? settings.audit_model,
    folders: settings.folders,
    off: settings.paused_folders ?? [],
    resolved: resolved !== null,
  };
}

/** A proxy row with what its web research runs on (`BuiltinSetup.web`), the engine's model in the picker's terms where the live list knows it. */
function withWeb(row: BuiltinSetup, research: EngineProxyProject["research"]): BuiltinSetup {
  if (research === undefined) return row;
  if (research === null) return { ...row, web: null };
  const harness = harnessForAgent(research.agent);
  const model = (research.model ? resolveSpecModel(harness, research.model, modelsFor(harness))?.id : undefined) ?? research.model;
  return { ...row, web: { harness, model } };
}

/**
 * The proxy row's line for its web research and fact-checks, as the engine reports what they run on (the owner, 2026-11-23:
 * with Codex picked they run on Claude, and the row must say so). Null where they run where the reviews do, or the engine did
 * not say. Called by `ui/AutomationsView.tsx`.
 */
export function proxyWebLine(setup: Pick<BuiltinSetup, "harness" | "model" | "web">): string | null {
  const web = setup.web;
  if (web === undefined) return null;
  if (web === null) return "No installed agent can run the web research and fact-checks: only one that can be kept from reading files may.";
  if (web.harness === setup.harness && web.model === setup.model) return null;
  const model = web.model ? resolveModel(web.harness, web.model).name : "its own model";
  return `Web research and fact-checks run on ${HARNESS_TITLE[web.harness]}, ${model}.`;
}

/**
 * The list's built-ins: the engine's own proxy and auditor projects and its
 * title job — so one set up from the dashboard or another device, or running
 * since install, shows here too — each carrying the model this machine
 * recorded for it where there is one. A kind the engine could not be asked
 * about falls back to this machine's records.
 */
export function mergeEngineSetups(local: readonly BuiltinSetup[], engine: EngineBuiltins): BuiltinSetup[] {
  const fromEngine = (
    kind: BuiltinSetupKind,
    source: { on: boolean; trigger: string; agent: string; model: string; off?: readonly string[]; resolved?: boolean },
    projects: readonly string[],
  ): BuiltinSetup[] =>
    projects.map((project) => {
      // The title job has no project, and `sameProject` matches no empty one.
      const record = local.find((s) => s.kind === kind && (kind === "jobs" || sameProject(s.project, project)));
      // What the engine resolved it runs on is shown as it is; a record of this machine cannot say otherwise.
      const chosen = source.resolved ? undefined : record;
      const among = kind === "jobs" ? JOBS_HARNESSES : ENGINE_HARNESSES;
      const harness = chosen?.harness ?? harnessForAgent(source.agent, among);
      // A resolved model in the picker's terms where the live list knows it (`opus` is Claude's newest Opus),
      // else the engine's own name: never a default the engine does not run.
      const resolvedModel = source.resolved
        ? (resolveSpecModel(harness, source.model, modelsFor(harness))?.id ?? source.model)
        : undefined;
      return {
        kind,
        project,
        harness,
        model: chosen?.model ?? resolvedModel ?? source.model,
        modelSettings: record?.modelSettings ?? {},
        enabled: source.on && !(source.off ?? []).includes(project),
        trigger: source.trigger,
      };
    });

  return [
    ...(engine.proxy
      ? engine.proxy.projects.flatMap((p) => fromEngine("proxy", p, [p.project]).map((row) => withWeb(row, p.research)))
      : local.filter((s) => s.kind === "proxy")),
    ...(engine.auditor
      ? fromEngine("auditor", engine.auditor, engine.auditor.folders)
      : local.filter((s) => s.kind === "auditor")),
    // Install-wide: one row, for every project. Where the engine writes titles on the agent CLIs
    // (its own choice, `engine` as the agent) the row shows the first of them, never the local
    // model this machine does not have, whatever an earlier save recorded here (the owner's Mac, 2026-11-12).
    ...(engine.jobs
      ? fromEngine("jobs", engine.jobs, [""]).map((row) => {
          const onAgents = engine.jobs?.agent === engineAgent("local") && engine.jobs.runsOn?.kind === "agents";
          const automatic = onAgents ? jobsAutomaticChoice(engine.jobs?.runsOn ?? null) : null;
          return automatic ? { ...row, harness: automatic.harness, model: automatic.model, modelSettings: {} } : row;
        })
      : local.filter((s) => s.kind === "jobs")),
  ];
}

export function subscribeBuiltinSetups(listener: () => void) {
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}
