import type { HarnessId } from "../../sessions/model/session";
import { modelsFor, nativeModelId, settingsDefaultModelId } from "../../sessions/model/models";
import { sameProject } from "../../memory/model/proxy";
import { titleModelDefault } from "../../settings/model/backgroundModel";
import { resolveSpecModel } from "../../../integrations/harness/core/modelNewest";
import type { AuditState, JobsRunsOn } from "../../memory/model/backgroundAgents";
import { isHarnessAvailable } from "../../../integrations/harness/core/availabilityState";
import { pathKey } from "../../../shared/lib/paths";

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
  // Only where the engine can run it now: on a machine without the local model (the owner's 8 GB
  // Mac, 2026-11-12) the default is never named, before the engine has answered or when it says nothing.
  return model && JOBS_HARNESSES.includes(model.harness) && isHarnessAvailable(model.harness) ? model : null;
}

/** The agents the engine writes titles on, as the screens name them: each on its model from the live list. */
function agentsOf(runsOn: JobsRunsOn) {
  return runsOn.agents.map(({ agent, model, effort }) => {
    const harness = harnessForAgent(agent, JOBS_HARNESSES);
    const found = model ? resolveSpecModel(harness, model, modelsFor(harness)) : null;
    const name = found?.name ?? `${agent} on ${model || "its own model"}`;
    return { harness, id: found?.id ?? settingsDefaultModelId(harness), text: `${name}${effort ? ` at ${effort} effort` : ""}` };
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
  jobs: { on: boolean; trigger: string; agent: string; model: string; runsOn?: JobsRunsOn | null } | null;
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
      return {
        kind,
        project,
        harness: chosen?.harness ?? harnessForAgent(source.agent, kind === "jobs" ? JOBS_HARNESSES : ENGINE_HARNESSES),
        model: chosen?.model ?? source.model,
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

/** One project's card in the list: its auditor and its proxy, each null where that kind has none for the project. */
export interface ProjectCard<T> {
  key: string;
  /** The folder as the first of the two names it. */
  project: string;
  auditor: T | null;
  proxy: T | null;
}

/**
 * The list's cards (the owner, 2026-11-17: "every project, both, the user just turns them on or off"): one per
 * project, its auditor and proxy side by side, matched by folder however it is spelled (`pathKey`), in the order the
 * projects first appear; the install-wide title job keeps a card of its own (`installWide`).
 */
export function projectCards<T extends Pick<BuiltinSetup, "kind" | "project">>(
  setups: readonly T[],
): { cards: ProjectCard<T>[]; installWide: T[] } {
  const cards = new Map<string, ProjectCard<T>>();
  const installWide: T[] = [];
  for (const setup of setups) {
    if (setup.kind === "jobs" || !setup.project.trim()) {
      installWide.push(setup);
      continue;
    }
    const key = pathKey(setup.project.trim());
    const card = cards.get(key) ?? { key, project: setup.project, auditor: null, proxy: null };
    // The first of a kind for a folder wins, as one switch per kind is all a card has.
    if (setup.kind === "auditor") card.auditor ??= setup;
    else card.proxy ??= setup;
    cards.set(key, card);
  }
  return { cards: [...cards.values()], installWide };
}

/** The agent and model every project's `kind` runs on, said once on the list; null when they differ or there is none. */
export function sharedRunsOn(
  setups: readonly Pick<BuiltinSetup, "kind" | "harness" | "model">[],
  kind: BuiltinSetupKind,
): { harness: HarnessId; model: string } | null {
  const of = setups.filter((s) => s.kind === kind);
  const [first] = of;
  if (!first || of.some((s) => s.harness !== first.harness || s.model !== first.model)) return null;
  return { harness: first.harness, model: first.model };
}

export function subscribeBuiltinSetups(listener: () => void) {
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}
