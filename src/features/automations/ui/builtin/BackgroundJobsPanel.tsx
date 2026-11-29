// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState, type ReactNode } from "react";
import { LoaderCircle } from "../../../../shared/ui/icons";
import type { HarnessId } from "../../../sessions/model/session";
import { Switch } from "../../../memory/ui/Switch";
import {
  awaitJobsRun,
  fetchJobs,
  jobsOn,
  parseJobs,
  runJobsNow,
  saveJobs,
  type JobsSettings,
  type JobsStatus,
} from "../../../memory/model/backgroundAgents";
import {
  engineAgent,
  engineModel,
  findBuiltinSetup,
  jobsAutomaticChoice,
  jobsChoice,
  recordBuiltinSetup,
} from "../../model/builtinSetups";
import { JobModelSummary } from "../../../settings/ui/AgentModelsSettings";
import {
  ACTION_FILLED,
  ACTION_OUTLINE,
  NumberField,
  PanelLoading,
  PanelShell,
  PanelUnavailable,
  reportUnavailable,
  Row,
  SaveNote,
  Section,
} from "./panelParts";
import type { BuiltinDefaults } from "./ProxyEditor";
import { clearError, reasonText, reportError } from "../../../notifications/model/errorNotices";

interface Draft {
  settings: JobsSettings;
  harness: HarnessId;
  model: string;
  modelSettings: Record<string, string>;
}

/** The card's trigger line for the title job (`AutomationsView.tsx` list rows). */
export const JOBS_TRIGGER = "Between sessions";

/** Whether two drafts hold the same setup. */
export function sameDraft(a: Draft, b: Draft): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The highest hourly cap the engine keeps (`settings.rs` MAX_JOBS_CALLS_PER_HOUR). */
const MAX_CALLS_PER_HOUR = 600;

const when = (ms: number | null) => (ms ? new Date(ms).toLocaleString() : "never");

/**
 * What the engine recorded about the job's runs, or nothing from an engine that
 * does not say; `runNow` heads it.
 */
function JobsStatusRows({ status, runNow }: { status: JobsStatus | null; runNow: ReactNode }) {
  if (!status) return null;
  return (
    <Section title="Runs">
      {runNow}
      <Row label="Last title written" hint={status.state === "never" ? "It has not run yet." : undefined}>
        <span className="text-[12px] text-content/70">{when(status.lastOkMs)}</span>
      </Row>
      {status.titledTotal !== null || status.pending !== null ? (
        <Row label="Sessions">
          <span className="text-[12px] text-content/70">
            {[
              status.titledTotal !== null ? `${status.titledTotal.toLocaleString()} titled` : "",
              status.pending !== null ? `${status.pending.toLocaleString()} waiting` : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </Row>
      ) : null}
    </Section>
  );
}

/**
 * A failure is a popup while the job is failing, never a box kept on the
 * page: it goes once a run works again, and one long past is not shown.
 */
function noteFailing(status: JobsStatus | null) {
  if (status?.state === "failing") {
    reportError("jobs:failing", "Background jobs are failing", { say: "Titles, summaries and the auditor are paused because the AI model did not answer. They try again by themselves.", details: status.lastError || "The model did not answer." });
  } else {
    clearError("jobs:failing");
  }
}

type AutomaticChoice = ReturnType<typeof jobsAutomaticChoice>;

function freshDraft(choice: AutomaticChoice, defaults: BuiltinDefaults): Draft {
  return {
    settings: { ...parseJobs({}).settings, mode: "local" },
    harness: choice?.harness ?? defaults.harness,
    model: choice?.model ?? defaults.model,
    modelSettings: {},
  };
}

function loadedJobsDraft(
  state: Awaited<ReturnType<typeof fetchJobs>>,
  automatic: AutomaticChoice,
  defaults: BuiltinDefaults,
): Draft {
  const local = findBuiltinSetup("jobs", "");
  // Set to the engine's own choice where the engine writes titles on the agent CLIs:
  // those are shown, never the Mini LLM this machine does not have, whatever an
  // earlier save recorded here.
  const onAgents = automatic?.automatic === true && state.settings.agent === engineAgent("local");
  const modelOverride = onAgents
    ? {}
    : local
      ? { harness: local.harness, model: local.model, modelSettings: local.modelSettings }
      : state.settings.agent
        ? jobsChoice(state.settings.agent, state.settings.local_model)
        : {};
  return {
    ...freshDraft(automatic, defaults),
    settings: state.settings,
    ...modelOverride,
  };
}

function useBackgroundJobsState(isNew: boolean, defaults: BuiltinDefaults) {
  const [jobsDefault, setJobsDefault] = useState(() => jobsAutomaticChoice(null));
  const [initial, setInitial] = useState<Draft | null>(() => (isNew ? freshDraft(jobsDefault, defaults) : null));
  const [draft, setDraft] = useState<Draft | null>(initial);
  const [locks, setLocks] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState<JobsStatus | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let alive = true;
    fetchJobs()
      .then((state) => {
        if (!alive) return;
        const automatic = jobsAutomaticChoice(state.runsOn);
        setJobsDefault(automatic);
        if (isNew) {
          const start = freshDraft(automatic, defaults);
          setInitial(start);
          setDraft(start);
          return;
        }
        const start = loadedJobsDraft(state, automatic, defaults);
        setLocks(state.locks);
        setStatus(state.status);
        noteFailing(state.status);
        setInitial(start);
        setDraft(start);
        clearError("jobs:load");
      })
      .catch((reason: unknown) => {
        // A new setup keeps the settings file's default; only an existing one needs the engine.
        if (!alive || isNew) return;
        setUnavailable(true);
        reportUnavailable("jobs:load", "background jobs", reason);
      });
    return () => {
      alive = false;
    };
    // `defaults` only seeds fields the engine does not keep.
  }, [isNew]);

  return { jobsDefault, initial, setInitial, draft, setDraft, locks, setLocks, status, setStatus, unavailable };
}

function modelPatchForSave(draft: Draft, initial: Draft, isNew: boolean, jobsDefault: AutomaticChoice) {
  const modelChanged =
    isNew ||
    draft.harness !== initial.harness ||
    draft.model !== initial.model ||
    JSON.stringify(draft.modelSettings) !== JSON.stringify(initial.modelSettings);
  if (!modelChanged) return {};
  const keepsAutomatic =
    jobsDefault?.automatic === true &&
    draft.harness === jobsDefault.harness &&
    draft.model === jobsDefault.model &&
    Object.keys(draft.modelSettings).length === 0;
  if (keepsAutomatic) {
    return { agent: engineAgent("local"), local_model: "", effort: "" };
  }
  return {
    agent: engineAgent(draft.harness),
    local_model: engineModel(draft.model),
    effort: draft.modelSettings.effort ?? "",
  };
}

function runResultMessage(after: JobsStatus, beforeRunMs: number | null, titledBefore: number | null): string {
  const recorded = after.lastRunMs !== null && after.lastRunMs > (beforeRunMs ?? 0);
  if (!recorded) return "The run ended without calling the model.";
  if (after.state === "failing" && after.lastFailMs === after.lastRunMs) return "The run failed.";
  const titled = after.titledTotal !== null && titledBefore !== null ? after.titledTotal - titledBefore : null;
  return titled !== null ? `Ran: ${titled.toLocaleString()} titled.` : "Ran.";
}

async function persistJobsDraft(
  draft: Draft,
  initial: Draft,
  isNew: boolean,
  jobsDefault: AutomaticChoice,
) {
  const current = (await fetchJobs()).settings;
  const next = await saveJobs({
    ...draft.settings,
    extra: current.extra,
    ...modelPatchForSave(draft, initial, isNew, jobsDefault),
  });
  recordBuiltinSetup({
    kind: "jobs",
    project: "",
    harness: draft.harness,
    model: draft.model,
    modelSettings: draft.modelSettings,
    enabled: jobsOn(next.settings),
    trigger: JOBS_TRIGGER,
  });
  return next;
}

async function executeSaveJobs(params: {
  draft: Draft;
  initial: Draft;
  isNew: boolean;
  jobsDefault: AutomaticChoice;
  setSaving: (v: boolean) => void;
  setMessage: (m: string | null) => void;
  setLocks: (l: Record<string, boolean>) => void;
  setStatus: (s: JobsStatus | null) => void;
  setInitial: (d: Draft) => void;
  setDraft: (d: Draft) => void;
}) {
  params.setSaving(true);
  params.setMessage(null);
  try {
    const next = await persistJobsDraft(params.draft, params.initial, params.isNew, params.jobsDefault);
    const saved = { ...params.draft, settings: next.settings };
    params.setLocks(next.locks);
    params.setStatus(next.status);
    noteFailing(next.status);
    params.setInitial(saved);
    params.setDraft(saved);
    params.setMessage(params.isNew ? "Title job created." : "Saved.");
    clearError("jobs:save");
  } catch (reason) {
    reportError(
      "jobs:save",
      params.isNew ? "Couldn't create background jobs" : "Couldn't save background jobs",
      { say: "Your background job settings were not saved. Try again.", details: reasonText(reason) },
    );
  } finally {
    params.setSaving(false);
  }
}

async function executeRunJobsNow(params: {
  status: JobsStatus | null;
  mounted: React.RefObject<boolean>;
  setRunning: (v: boolean) => void;
  setMessage: (m: string | null) => void;
  setStatus: (s: JobsStatus | null) => void;
}) {
  const before = params.status?.lastRunMs ?? null;
  const titledBefore = params.status?.titledTotal ?? null;
  params.setRunning(true);
  params.setMessage(null);
  try {
    const answer = await runJobsNow();
    clearError("jobs:run");
    if (!answer.started) {
      if (params.mounted.current) params.setMessage(answer.reason);
      return;
    }
    const after = await awaitJobsRun(() => params.mounted.current);
    if (!after || !params.mounted.current) return;
    params.setStatus(after);
    noteFailing(after);
    params.setMessage(runResultMessage(after, before, titledBefore));
  } catch (reason) {
    reportError("jobs:run", "Couldn't run background jobs", {
      say: "The jobs did not start. Try again in a moment.",
      details: reasonText(reason),
    });
  } finally {
    if (params.mounted.current) params.setRunning(false);
  }
}

/**
 * The engine's title job: between sessions a model gives each session a title
 * in place of its first prompt's opening words, so memory reads clearly. One
 * setup for every project, kept by the engine (`/v1/memory/settings/jobs`). A
 * new one is edited entirely in Watchman and reaches the engine only when
 * Create is pressed.
 */
export function BackgroundJobsPanel({
  isNew,
  defaults,
  onCancel,
}: {
  isNew: boolean;
  defaults: BuiltinDefaults;
  onCancel: () => void;
}) {
  const { jobsDefault, initial, setInitial, draft, setDraft, locks, setLocks, status, setStatus, unavailable } =
    useBackgroundJobsState(isNew, defaults);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  if (unavailable && !draft) {
    return (
      <PanelShell title="Background jobs">
        <PanelUnavailable what="background jobs" />
      </PanelShell>
    );
  }
  if (!draft || !initial) return <PanelLoading label="Loading background jobs…" />;

  const settings = draft.settings;
  const on = jobsOn(settings);
  const dirty = !sameDraft(draft, initial);
  const baseFresh = freshDraft(jobsDefault, defaults);
  const defaultDraft: Draft = { ...baseFresh, settings: { ...baseFresh.settings, extra: settings.extra } };
  const patch = (next: Partial<Draft>) => {
    setMessage(null);
    setDraft({ ...draft, ...next });
  };

  return (
    <BackgroundJobsBody
      isNew={isNew}
      draft={draft}
      defaultDraft={defaultDraft}
      on={on}
      dirty={dirty}
      saving={saving}
      running={running}
      message={message}
      locks={locks}
      status={status}
      runBlocked={!on ? "Switch the job on first." : dirty ? "Save first: a run uses the saved model." : null}
      onCancel={onCancel}
      onReset={() => patch(defaultDraft)}
      onSave={() =>
        void executeSaveJobs({
          draft,
          initial,
          isNew,
          jobsDefault,
          setSaving,
          setMessage,
          setLocks,
          setStatus,
          setInitial,
          setDraft,
        })
      }
      onRunNow={() => void executeRunJobsNow({ status, mounted, setRunning, setMessage, setStatus })}
      onPatchSettings={(next) => patch({ settings: { ...settings, ...next } })}
    />
  );
}

function BackgroundJobsBody({
  isNew,
  draft,
  defaultDraft,
  on,
  dirty,
  saving,
  running,
  message,
  locks,
  status,
  runBlocked,
  onCancel,
  onReset,
  onSave,
  onRunNow,
  onPatchSettings,
}: {
  isNew: boolean;
  draft: Draft;
  defaultDraft: Draft;
  on: boolean;
  dirty: boolean;
  saving: boolean;
  running: boolean;
  message: string | null;
  locks: Record<string, boolean>;
  status: JobsStatus | null;
  runBlocked: string | null;
  onCancel: () => void;
  onReset: () => void;
  onSave: () => void;
  onRunNow: () => void;
  onPatchSettings: (next: Partial<JobsSettings>) => void;
}) {
  const settings = draft.settings;
  const lockedNote = Object.entries(locks)
    .filter(([, locked]) => locked)
    .map(([field]) => field);
  const runNowRow = isNew ? null : (
    <Row label="Run now" hint={runBlocked ?? "Instead of waiting for the interval."}>
      <button type="button" className={ACTION_OUTLINE} disabled={running || runBlocked !== null} onClick={onRunNow}>
        {running ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
        {running ? "Running…" : "Run now"}
      </button>
    </Row>
  );

  return (
    <PanelShell
      title="Background jobs"
      actions={
        <JobsHeaderActions
          isNew={isNew}
          canReset={!sameDraft(draft, defaultDraft)}
          canSave={(isNew || dirty) && !saving && draft.model !== ""}
          saving={saving}
          message={message}
          onCancel={onCancel}
          onReset={onReset}
          onSave={onSave}
        />
      }
      status={
        <>
          <Switch
            label={on ? "Turn the title job off" : "Turn the title job on"}
            on={on}
            disabled={locks.mode}
            onChange={(next) => onPatchSettings({ mode: next ? (on ? settings.mode : "local") : "off" })}
          />
          <span>{on ? (status?.state === "failing" ? "Active · failing" : "Active") : "Inactive"}</span>
          <span aria-hidden className="ml-2 h-3 w-px bg-content/15" />
          <span className="truncate">
            Between sessions, the model below gives each session a title in place of its first words.
          </span>
        </>
      }
    >
      <section>
        <h2 className="px-1 text-[12px] font-medium text-content/50">Model</h2>
        <div className="mt-3">
          <JobModelSummary job="titles" />
        </div>
      </section>

      <JobsStatusRows status={status} runNow={runNowRow} />
      <JobsPaceSection settings={settings} locks={locks} onPatchSettings={onPatchSettings} />

      {lockedNote.length ? (
        <p className="px-1 text-[12px] text-content/40">
          Pinned by an environment variable, so not editable here: {lockedNote.join(", ")}.
        </p>
      ) : null}
    </PanelShell>
  );
}

function JobsHeaderActions({
  isNew,
  canReset,
  canSave,
  saving,
  message,
  onCancel,
  onReset,
  onSave,
}: {
  isNew: boolean;
  canReset: boolean;
  canSave: boolean;
  saving: boolean;
  message: string | null;
  onCancel: () => void;
  onReset: () => void;
  onSave: () => void;
}) {
  return (
    <>
      <SaveNote message={message} />
      {isNew ? (
        <button type="button" className={ACTION_OUTLINE} onClick={onCancel}>
          Cancel
        </button>
      ) : canReset ? (
        <button
          type="button"
          className={ACTION_OUTLINE}
          title="Put the default setup back; Save applies it"
          onClick={onReset}
        >
          Reset
        </button>
      ) : null}
      <button type="button" className={ACTION_FILLED} disabled={!canSave} onClick={onSave}>
        {saving ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
        {isNew ? "Create" : "Save"}
      </button>
    </>
  );
}

function JobsPaceSection({
  settings,
  locks,
  onPatchSettings,
}: {
  settings: JobsSettings;
  locks: Record<string, boolean>;
  onPatchSettings: (next: Partial<JobsSettings>) => void;
}) {
  return (
    <Section title="Pace">
      <Row label="Titles per cycle" hint="Model calls per cycle for titling.">
        <NumberField
          label="Titles per cycle"
          value={settings.max_calls}
          min={1}
          max={1000}
          disabled={locks.max_calls}
          onChange={(max_calls) => onPatchSettings({ max_calls })}
        />
      </Row>
      <Row label="Interval (seconds)" hint="0 = every cycle of the engine's background loop.">
        <NumberField
          label="Interval in seconds"
          value={settings.interval_secs}
          min={0}
          max={86400}
          disabled={locks.interval_secs}
          onChange={(interval_secs) => onPatchSettings({ interval_secs })}
        />
      </Row>
      {settings.max_calls_per_hour !== null ? (
        <Row label="Model calls per hour" hint="At most this many in any hour, however short the interval.">
          <NumberField
            label="Model calls per hour"
            value={settings.max_calls_per_hour}
            min={1}
            max={MAX_CALLS_PER_HOUR}
            disabled={locks.max_calls_per_hour}
            onChange={(max_calls_per_hour) => onPatchSettings({ max_calls_per_hour })}
          />
        </Row>
      ) : null}
    </Section>
  );
}
