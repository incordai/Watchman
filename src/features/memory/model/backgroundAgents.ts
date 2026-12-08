// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, list, record } from "./memoryEngine";

/*
 * The engine's own background agents: the title job (background jobs) and the
 * code auditor. Settings objects round-trip whole: the engine may send fields
 * this app does not model yet, and a save must hand them back untouched rather
 * than erase them.
 *
 * Read by the Automations page (`automations/ui/AutomationsView.tsx`, its list
 * and switch) and its editors (`builtin/BackgroundJobsPanel.tsx`,
 * `builtin/AuditorEditor.tsx`).
 */

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const num = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

/* ── Background jobs (the title job) ──────────────────────────────────────── */

/**
 * The engine's title job (`GET/POST /v1/memory/settings/jobs`): between
 * sessions a model gives each session a title in place of its first prompt's
 * opening words. Daily rollups were retired with the engine's old store and
 * are not modelled; any rollup field an engine still sends round-trips in `extra`.
 */
export interface JobsSettings {
  /** "local" runs on an agent CLI, "service" on the Incord API, "off" stops it. */
  mode: string;
  agent: string;
  local_model: string;
  effort: string;
  service_model: string;
  /** Titles written per cycle, at most. */
  max_calls: number;
  /** Seconds between cycles; 0 lets the engine pace itself. */
  interval_secs: number;
  /**
   * Model calls the job may spend in any rolling hour, across cycles: what
   * keeps a short interval from running hundreds of sessions an hour. Null
   * from an engine without the cap, which is then sent nothing for it.
   */
  max_calls_per_hour: number | null;
  /** Every other field the engine sent, returned untouched on save. */
  extra: Record<string, unknown>;
}

/** How the job has been doing, as the engine recorded it. */
export interface JobsStatus {
  state: "off" | "never" | "ok" | "failing" | "unknown";
  lastRunMs: number | null;
  lastOkMs: number | null;
  lastFailMs: number | null;
  lastError: string;
  titledTotal: number | null;
  pending: number | null;
  /** A run is asked for or going now. */
  running: boolean;
}

/** One agent CLI that writes titles, as the engine names it, its model as the settings write it, and its effort. */
export interface JobsAgent {
  agent: string;
  model: string;
  effort: string;
}

/**
 * What writes the titles now, as the engine decides it (`title_job.rs` runs_on): the local
 * model (`engine`), the local model with agent CLIs behind it (`engine_then_agents`), the
 * agent CLIs alone (`agents`, e.g. a machine under 10 GB, which never has the Mini LLM),
 * nothing (`skip`) or the owner's saved choice (`as_saved`).
 */
export interface JobsRunsOn {
  kind: "engine" | "engine_then_agents" | "agents" | "skip" | "as_saved" | "unknown";
  agents: JobsAgent[];
}

export interface JobsState {
  settings: JobsSettings;
  /** Fields pinned by an environment variable, which the UI must not edit. */
  locks: Record<string, boolean>;
  /** Null from an engine that does not report it: nothing is claimed either way. */
  status: JobsStatus | null;
  /** Null from an engine that does not report it. */
  runsOn: JobsRunsOn | null;
  /** What the engine resolved the title job actually runs on now (`{ agent, model }`), or null from an older engine. */
  resolved: { agent: string; model: string } | null;
}

const RUNS_ON_KINDS = ["engine", "engine_then_agents", "agents", "skip", "as_saved"] as const;

function parseRunsOn(value: unknown): JobsRunsOn | null {
  if (value === undefined || value === null) return null;
  const r = record(value);
  const kind = str(r.kind);
  const agents = (Array.isArray(r.agents) ? r.agents : [])
    .map((a) => record(a))
    .map((a) => ({ agent: str(a.agent), model: str(a.model), effort: str(a.effort) }))
    .filter((a) => a.agent !== "");
  return {
    kind: (RUNS_ON_KINDS as readonly string[]).includes(kind) ? (kind as JobsRunsOn["kind"]) : "unknown",
    agents,
  };
}

const JOB_FIELDS = [
  "mode",
  "agent",
  "local_model",
  "effort",
  "service_model",
  "max_calls",
  "interval_secs",
  "max_calls_per_hour",
] as const;

const JOB_STATES = ["off", "never", "ok", "failing"] as const;

const optNum = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

function parseJobsStatus(value: unknown): JobsStatus | null {
  if (value === undefined || value === null) return null;
  const s = record(value);
  const state = str(s.state);
  return {
    state: (JOB_STATES as readonly string[]).includes(state) ? (state as JobsStatus["state"]) : "unknown",
    lastRunMs: optNum(s.last_run_ms),
    lastOkMs: optNum(s.last_ok_ms),
    lastFailMs: optNum(s.last_fail_ms),
    lastError: str(s.last_error),
    titledTotal: optNum(s.titled_total),
    pending: optNum(s.pending),
    running: s.running === true,
  };
}

/** Whether the job runs: any mode but "off". */
export const jobsOn = (settings: Pick<JobsSettings, "mode">) => settings.mode !== "off";

/** The model the job runs on, for the mode it is in. */
export const jobsModel = (settings: Pick<JobsSettings, "mode" | "local_model" | "service_model">) =>
  settings.mode === "service" ? settings.service_model : settings.local_model;

function without(source: Record<string, unknown>, keys: readonly string[]) {
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (!keys.includes(key)) rest[key] = value;
  }
  return rest;
}

export function parseJobs(body: unknown): JobsState {
  const root = record(body);
  const s = record(root.settings);
  const locks: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(record(root.env_locks))) {
    locks[key] = value === true;
  }
  return {
    settings: {
      mode: str(s.mode, "off"),
      agent: str(s.agent),
      local_model: str(s.local_model),
      effort: str(s.effort),
      service_model: str(s.service_model),
      max_calls: num(s.max_calls, 5),
      interval_secs: num(s.interval_secs, 0),
      max_calls_per_hour: optNum(s.max_calls_per_hour),
      extra: without(s, JOB_FIELDS),
    },
    locks,
    status: parseJobsStatus(root.status),
    runsOn: parseRunsOn(root.runs_on),
    resolved: (() => {
      if (root.resolved === undefined || root.resolved === null) return null;
      const r = record(root.resolved);
      const agent = str(r.agent).trim();
      return agent ? { agent, model: str(r.model).trim() } : null;
    })(),
  };
}

export function jobsBody(settings: JobsSettings): Record<string, unknown> {
  const { extra, max_calls_per_hour, ...known } = settings;
  return {
    ...extra,
    ...known,
    // The engine stores an absent hosted model as null, not "".
    service_model: known.service_model || null,
    // An engine without the hourly cap is sent nothing it would not keep.
    ...(max_calls_per_hour === null ? {} : { max_calls_per_hour }),
  };
}

export const fetchJobs = async () => parseJobs(await engineJson(ENGINE_API.settings.jobs));
export const saveJobs = async (settings: JobsSettings) =>
  parseJobs(await engineJson(ENGINE_API.settings.jobs, { json: jobsBody(settings) }));
/** What `runJobsNow` got: a run started, or the engine's reason it will not start one now. */
export type RunNowAnswer = { started: true } | { started: false; reason: string };

/** The engine's refusals of a run (off, already running, the hour's calls spent), and their reason. */
const RUN_REFUSED = /^memory engine answered (?:409|429): (.+)$/s;

/**
 * Runs the title job now (`POST /v1/memory/settings/jobs/run`). It only starts
 * the run: what it did shows in the status `fetchJobs` reads once it is done.
 * The engine refuses, with its reason, while the jobs are off, a run is
 * already going or the hour's model calls are spent; anything else throws.
 */
export async function runJobsNow(): Promise<RunNowAnswer> {
  try {
    await engineJson(ENGINE_API.settings.jobsRun, { json: {} });
    return { started: true };
  } catch (error) {
    const refused = error instanceof Error ? RUN_REFUSED.exec(error.message) : null;
    if (!refused) throw error;
    const reason = refused[1]!.trim();
    return { started: false, reason: reason.charAt(0).toUpperCase() + reason.slice(1) };
  }
}

/** How often the panel asks the engine whether the run has ended: the screen's refresh, not a time the job keeps. */
const REFRESH_MS = 3_000;

/**
 * After `runJobsNow`: the job's status once the engine says the run has ended
 * (`running` false), however long it takes — no time limit of its own. A read
 * that fails (the engine restarting) is asked again. Null only when
 * `stillWanted` turns false: the panel closed.
 */
export async function awaitJobsRun(
  stillWanted: () => boolean,
  read: () => Promise<JobsState> = fetchJobs,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
): Promise<JobsStatus | null> {
  while (stillWanted()) {
    await wait(REFRESH_MS);
    // Closed while waiting: ask the engine nothing more.
    if (!stillWanted()) break;
    const status = await read().then((state) => state.status, () => null);
    if (status && !status.running) return status;
  }
  return null;
}

/* ── Code auditor ─────────────────────────────────────────────────────────── */

export type AuditPairingPolicy = "same_vendor_tiered" | "cross_family" | "follow_active";

export const AUDIT_PAIRING_POLICIES: { value: AuditPairingPolicy; label: string }[] = [
  { value: "same_vendor_tiered", label: "Same-vendor tiered" },
  { value: "cross_family", label: "Cross-family" },
  { value: "follow_active", label: "Follow active" },
];

export interface AuditSettings {
  enabled: boolean;
  folders: string[];
  /** "cli" runs on an agent CLI, "service" on the Incord API. */
  source: string;
  agent: string;
  audit_model: string;
  coder_model: string;
  effort: string;
  cadence: string;
  budget: number;
  settle_minutes: number;
  max_rounds: number;
  /**
   * The auditor's model also reads each changed file (engine `llm_enabled`, off by default): off, only the static
   * checks run (size, complexity, import cycles) and no model is used to find problems.
   */
  llm_enabled: boolean;
  /**
   * Auditor vs worker model pairing strategy (W2): supports both same-vendor tiered
   * (e.g. Carbon auditor + Neon coder) and cross-family (e.g. Opus auditor + Neon coder).
   */
  pairing_policy: AuditPairingPolicy | null;
  /**
   * Cold unanchored audit (W2): auditor inspects artifacts without the worker's chain-of-thought
   * narrative to avoid confirmation bias.
   */
  cold_unanchored: boolean | null;
  /**
   * Folders still listed but not audited: the auditor is off there while
   * `enabled` stays on for the rest. Null from an engine without the
   * per-folder switch, which can only turn the auditor on or off everywhere.
   */
  paused_folders: string[] | null;
  /**
   * Insi's daily limit per project in AGENT MINUTES (the owner, 2026-11-17; engine `insi_daily_minutes`, default
   * 60, 0 = Insi off). Null from an engine without Insi, which is then sent nothing.
   */
  insi_daily_minutes: number | null;
  /**
   * Insi also researches and proposes new work (the owner, 2026-11-19; engine `insi_research`, default off): off, it
   * only fixes failing checks and GitHub issues. Null from an engine without the switch, which is then sent nothing.
   */
  insi_research: boolean | null;
  extra: Record<string, unknown>;
}

export interface AuditState {
  settings: AuditSettings;
  /**
   * The agent and models the auditor runs on, as the engine resolved them: a blank choice is automatic there
   * (engine `audit::auditor_now`; the checker's `audit::checker_model`, the auditor's model unless one is chosen).
   * `checkerModel` is "" from an engine that does not name it. Null from an engine that does not say.
   */
  resolved: { agent: string; model: string; checkerModel: string } | null;
}

const AUDIT_FIELDS = [
  "enabled",
  "folders",
  "source",
  "agent",
  "audit_model",
  "coder_model",
  "effort",
  "cadence",
  "budget",
  "settle_minutes",
  "max_rounds",
  "llm_enabled",
  "pairing_policy",
  "cold_unanchored",
  "paused_folders",
  "insi_daily_minutes",
  "insi_research",
] as const;

const PAIRING_POLICY_VALUES = ["same_vendor_tiered", "cross_family", "follow_active"] as const;

export const AUDIT_CADENCES = [
  { value: "hourly", label: "Hourly" },
  { value: "every_6h", label: "Every 6 hours" },
  { value: "daily", label: "Daily" },
  { value: "end_of_day", label: "End of day" },
];

export function parseAudit(body: unknown): AuditState {
  const root = record(body);
  const s = record(root.settings);
  return {
    settings: {
      enabled: s.enabled === true,
      folders: list(s.folders).filter((f): f is string => typeof f === "string"),
      source: str(s.source, "cli"),
      agent: str(s.agent),
      audit_model: str(s.audit_model),
      coder_model: str(s.coder_model),
      effort: str(s.effort),
      cadence: str(s.cadence, "hourly"),
      budget: num(s.budget, 10),
      settle_minutes: num(s.settle_minutes, 2),
      max_rounds: num(s.max_rounds, 6),
      llm_enabled: s.llm_enabled === true,
      pairing_policy:
        typeof s.pairing_policy === "string" &&
        (PAIRING_POLICY_VALUES as readonly string[]).includes(s.pairing_policy)
          ? (s.pairing_policy as AuditPairingPolicy)
          : null,
      cold_unanchored: typeof s.cold_unanchored === "boolean" ? s.cold_unanchored : null,
      paused_folders: Array.isArray(s.paused_folders)
        ? s.paused_folders.filter((f): f is string => typeof f === "string")
        : null,
      insi_daily_minutes: typeof s.insi_daily_minutes === "number" ? s.insi_daily_minutes : null,
      insi_research: typeof s.insi_research === "boolean" ? s.insi_research : null,
      extra: without(s, AUDIT_FIELDS),
    },
    resolved: parseResolved(root.resolved),
  };
}

/** The engine's `resolved` auditor: agent and model strings, the agent named; null otherwise. */
function parseResolved(value: unknown): AuditState["resolved"] {
  const r = record(value);
  return typeof r.agent === "string" && r.agent.trim() !== "" && typeof r.model === "string"
    ? {
        agent: r.agent.trim(),
        model: r.model.trim(),
        checkerModel: typeof r.checker_model === "string" ? r.checker_model.trim() : "",
      }
    : null;
}

export function auditBody(settings: AuditSettings): Record<string, unknown> {
  const {
    extra,
    paused_folders,
    insi_daily_minutes,
    insi_research,
    pairing_policy,
    cold_unanchored,
    ...known
  } = settings;
  // An engine without the switch (or without Insi) is sent nothing it would not keep.
  return {
    ...extra,
    ...known,
    ...(paused_folders === null ? {} : { paused_folders }),
    ...(insi_daily_minutes === null ? {} : { insi_daily_minutes }),
    ...(insi_research === null ? {} : { insi_research }),
    ...(pairing_policy === null ? {} : { pairing_policy }),
    ...(cold_unanchored === null ? {} : { cold_unanchored }),
  };
}

/** Whether this engine can switch the auditor per folder: it reports the paused list. */
export const auditPerFolder = (settings: Pick<AuditSettings, "paused_folders">) => settings.paused_folders !== null;

/** Whether the auditor works in this folder: it is enabled and the folder is not paused. */
export const auditOnFor = (settings: Pick<AuditSettings, "enabled" | "paused_folders">, folder: string) =>
  settings.enabled && !(settings.paused_folders ?? []).includes(folder);

/**
 * The settings with the auditor switched on or off for ONE folder, every other
 * folder as it was. Switching one on while the auditor is off turns it on and
 * pauses every other folder, so none starts behind the owner's back. Null when
 * this engine cannot switch per folder.
 */
export function withFolderAudit(settings: AuditSettings, folder: string, on: boolean): AuditSettings | null {
  if (!auditPerFolder(settings) || !settings.folders.includes(folder)) return null;
  const paused = new Set(settings.paused_folders ?? []);
  if (on && !settings.enabled) {
    for (const f of settings.folders) paused.add(f);
  }
  if (on) paused.delete(folder);
  else paused.add(folder);
  return {
    ...settings,
    enabled: settings.enabled || on,
    paused_folders: settings.folders.filter((f) => paused.has(f)),
  };
}

/** What `POST /v1/memory/insi/run` is sent: the one project to run Insi on now. */
export const insiRunBody = (folder: string) => ({ folder });

/**
 * Run Insi on `folder` now (engine `insi_runner::run_now`): only where the auditor is on, one run at a time, within
 * the day's agent minutes. The engine's answer: whether it started, and why not.
 */
export const runInsiNow = async (folder: string) =>
  record(await engineJson(ENGINE_API.settings.insiRun, { json: insiRunBody(folder) }));

/**
 * The auditor's settings, and what it runs on: for `folder`'s project when given (automatic follows the agent that
 * project's sessions run, engine `audit::auditor_now_in`), else this machine's default choice.
 */
export const fetchAudit = async (folder?: string) =>
  parseAudit(
    await engineJson(folder ? `${ENGINE_API.settings.audit}?cwd=${encodeURIComponent(folder)}` : ENGINE_API.settings.audit),
  );
export const saveAudit = async (settings: AuditSettings) =>
  parseAudit(await engineJson(ENGINE_API.settings.audit, { json: auditBody(settings) }));
