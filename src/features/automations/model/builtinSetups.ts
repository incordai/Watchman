import type { HarnessId } from "../../sessions/model/session";
import { nativeModelId } from "../../sessions/model/models";
import { sameProject } from "../../memory/model/proxy";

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

const ENGINE_AGENT: Partial<Record<HarnessId, string>> = { antigravity: "agy" };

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
export function harnessForAgent(agent: string): HarnessId {
  return ENGINE_HARNESSES.find((harness) => engineAgent(harness) === agent) ?? ENGINE_HARNESSES[0]!;
}

/**
 * What the Incord engine itself says is set up: the proxy's briefed projects
 * and the auditor's folders — each switched on or off per project, under the
 * one master switch (`on`) the engine keeps for all of them — and the
 * install-wide title job. `null` for a kind the engine could not be asked about.
 */
export interface EngineBuiltins {
  proxy: {
    on: boolean;
    trigger: string;
    agent: string;
    model: string;
    projects: readonly string[];
    /** Projects whose proxy is switched off while `on` stays on for the rest. */
    off: readonly string[];
  } | null;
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
        harness: record?.harness ?? harnessForAgent(source.agent),
        model: record?.model ?? source.model,
        ...(record?.fixerModel ? { fixerModel: record.fixerModel } : {}),
        modelSettings: record?.modelSettings ?? {},
        enabled: source.on && !(source.off ?? []).includes(project),
        trigger: source.trigger,
      };
    });

  return [
    ...(engine.proxy
      ? fromEngine("proxy", engine.proxy, engine.proxy.projects)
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
