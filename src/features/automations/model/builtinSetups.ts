import type { HarnessId } from "../../sessions/model/session";
import { modelsFor, nativeModelId, settingsDefaultModelId } from "../../sessions/model/models";
import { sameProject } from "../../memory/model/proxy";
import { titleModelDefault } from "../../settings/model/backgroundModel";
import { resolveSpecModel } from "../../../integrations/harness/core/modelNewest";
import type { JobsRunsOn } from "../../memory/model/backgroundAgents";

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
  /** The auditor's second model, on the same harness. */
  fixerModel?: string;
  modelSettings: Record<string, string>;
  enabled: boolean;
  /** The card's trigger line, as last saved. */
  trigger: string;
}

const STORAGE_KEY = "watchman.automations.builtins.v1";
const CHANGE_EVENT = "watchman:builtin-setups";

/** The agent CLIs the Incord engine can run its built-ins on. */
export const ENGINE_HARNESSES: readonly HarnessId[] = ["claude", "codex", "antigravity"];

/**
 * What the title job can run on: those CLIs, or the engine's own model on this
 * PC (`local`, the engine's agent `engine` — `incord-memory-service`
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
 * engine's model name is — else that harness's default.
 */
export function engineChoice(
  agent: string,
  model: string,
  among: readonly HarnessId[] = ENGINE_HARNESSES,
): { harness: HarnessId; model: string } {
  const harness = harnessForAgent(agent, among);
  const known = modelsFor(harness).find((m) => nativeModelId(m) === model);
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
  return model && JOBS_HARNESSES.includes(model.harness) ? model : null;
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
    const fallback = jobsDefaultChoice();
    return fallback ? { ...fallback, automatic: false } : null;
  }
  const named = runsOn.agents.map(({ agent, model, effort }) => {
    const harness = harnessForAgent(agent, JOBS_HARNESSES);
    const found = model ? resolveSpecModel(harness, model, modelsFor(harness)) : null;
    const name = found?.name ?? `${agent} on ${model || "its own model"}`;
    return { harness, id: found?.id ?? settingsDefaultModelId(harness), text: `${name}${effort ? ` at ${effort} effort` : ""}` };
  });
  const first = named[0]!;
  return {
    harness: first.harness,
    model: first.id,
    label: `your agents, each on its cheapest model: ${named.map((n) => n.text).join(", then ")} (Incord Mini is not on this machine)`,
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
  } | null;
  jobs: { on: boolean; trigger: string; agent: string; model: string } | null;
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
    source: { on: boolean; trigger: string; agent: string; model: string; off?: readonly string[] },
    projects: readonly string[],
  ): BuiltinSetup[] =>
    projects.map((project) => {
      // The title job has no project, and `sameProject` matches no empty one.
      const record = local.find((s) => s.kind === kind && (kind === "jobs" || sameProject(s.project, project)));
      return {
        kind,
        project,
        harness: record?.harness ?? harnessForAgent(source.agent, kind === "jobs" ? JOBS_HARNESSES : ENGINE_HARNESSES),
        model: record?.model ?? source.model,
        ...(record?.fixerModel ? { fixerModel: record.fixerModel } : {}),
        modelSettings: record?.modelSettings ?? {},
        enabled: source.on && !(source.off ?? []).includes(project),
        trigger: source.trigger,
      };
    });

  return [
    ...(engine.proxy
      ? engine.proxy.projects.flatMap((p) => fromEngine("proxy", p, [p.project]))
      : local.filter((s) => s.kind === "proxy")),
    ...(engine.auditor
      ? fromEngine("auditor", engine.auditor, engine.auditor.folders)
      : local.filter((s) => s.kind === "auditor")),
    // Install-wide: one row, for every project.
    ...(engine.jobs ? fromEngine("jobs", engine.jobs, [""]) : local.filter((s) => s.kind === "jobs")),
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
