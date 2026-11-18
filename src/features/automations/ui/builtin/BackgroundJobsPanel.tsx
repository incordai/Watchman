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
  JOBS_HARNESSES,
  jobsAutomaticChoice,
  jobsChoice,
  recordBuiltinSetup,
} from "../../model/builtinSetups";
import {
  ACTION_FILLED,
  ACTION_OUTLINE,
  NumberField,
  PanelLoading,
  PanelShell,
  PanelUnavailable,
  PickerBar,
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
    reportError("jobs:failing", "Background jobs are failing", status.lastError || "The model did not answer.");
  } else {
    clearError("jobs:failing");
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
  // The title job's default: what the engine itself writes titles on when nothing is chosen
  // (`jobsAutomaticChoice` from its `runs_on`): the local Mini LLM where this machine has it,
  // else the user's agent CLIs on their cheapest models (a machine under 10 GB never has the
  // Mini LLM, the owner, 2026-11-11). Until the engine answers, the settings file's default;
  // with neither, the model a new automation would start on.
  const [jobsDefault, setJobsDefault] = useState(() => jobsAutomaticChoice(null));
  const freshWith = (choice: typeof jobsDefault): Draft => ({
    settings: { ...parseJobs({}).settings, mode: "local" },
    harness: choice?.harness ?? defaults.harness,
    model: choice?.model ?? defaults.model,
    modelSettings: {},
  });
  const fresh = () => freshWith(jobsDefault);
  const [initial, setInitial] = useState<Draft | null>(() => (isNew ? fresh() : null));
  const [draft, setDraft] = useState<Draft | null>(initial);
  const [locks, setLocks] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState<JobsStatus | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // A run outlives the panel being closed; its answer then goes nowhere.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    fetchJobs()
      .then((state) => {
        if (!alive) return;
        const automatic = jobsAutomaticChoice(state.runsOn);
        setJobsDefault(automatic);
        if (isNew) {
          // A new setup starts on what the engine would run, not a model it cannot.
          const start = freshWith(automatic);
          setInitial(start);
          setDraft(start);
          return;
        }
        const local = findBuiltinSetup("jobs", "");
        // Set to the engine's own choice where the engine writes titles on the agent CLIs:
        // those are shown, never the Mini LLM this machine does not have, whatever an
        // earlier save recorded here.
        const onAgents = automatic?.automatic === true && state.settings.agent === engineAgent("local");
        // Else this machine's record of the choice, else what the engine is set to —
        // so a job set to the engine's own model shows it, not a default CLI.
        const start: Draft = {
          ...freshWith(automatic),
          settings: state.settings,
          ...(onAgents
            ? {}
            : local
              ? { harness: local.harness, model: local.model, modelSettings: local.modelSettings }
              : state.settings.agent
                ? jobsChoice(state.settings.agent, state.settings.local_model)
                : {}),
        };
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
  // The defaults, keeping the engine's own fields this screen never edits.
  const defaultDraft: Draft = { ...fresh(), settings: { ...fresh().settings, extra: settings.extra } };
  const patch = (next: Partial<Draft>) => {
    setMessage(null);
    setDraft({ ...draft, ...next });
  };
  const patchSettings = (next: Partial<JobsSettings>) =>
    patch({ settings: { ...settings, ...next } });
  const modelChanged =
    isNew ||
    draft.harness !== initial.harness ||
    draft.model !== initial.model ||
    JSON.stringify(draft.modelSettings) !== JSON.stringify(initial.modelSettings);

  // The automatic choice left as it is: saved as the engine's own choice, never pinned to one CLI.
  const keepsAutomatic =
    jobsDefault?.automatic === true &&
    draft.harness === jobsDefault.harness &&
    draft.model === jobsDefault.model &&
    Object.keys(draft.modelSettings).length === 0;
  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      // The engine's current copy supplies the fields this screen does not edit.
      const current = (await fetchJobs()).settings;
      const next = await saveJobs({
        ...settings,
        extra: current.extra,
        ...(modelChanged
          ? keepsAutomatic
            ? // The engine's own choice, so it keeps writing titles on the agent CLIs in turn.
              { agent: engineAgent("local"), local_model: "", effort: "" }
            : {
                agent: engineAgent(draft.harness),
                local_model: engineModel(draft.model),
                effort: draft.modelSettings.effort ?? "",
              }
          : {}),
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
      const saved = { ...draft, settings: next.settings };
      setLocks(next.locks);
      setStatus(next.status);
      noteFailing(next.status);
      setInitial(saved);
      setDraft(saved);
      setMessage(isNew ? "Title job created." : "Saved.");
      clearError("jobs:save");
    } catch (reason) {
      reportError(
        "jobs:save",
        isNew ? "Couldn't create background jobs" : "Couldn't save background jobs",
        reasonText(reason),
      );
    } finally {
      setSaving(false);
    }
  };

  // The engine runs what it has saved, so a run waits for unsaved changes.
  const runBlocked = !on ? "Switch the job on first." : dirty ? "Save first: a run uses the saved model." : null;
  const runNow = async () => {
    const before = status?.lastRunMs ?? null;
    const titledBefore = status?.titledTotal ?? null;
    setRunning(true);
    setMessage(null);
    try {
      const answer = await runJobsNow();
      clearError("jobs:run");
      if (!answer.started) {
        // Not an error: the engine says why it will not run now (the hour's calls spent, say).
        if (mounted.current) setMessage(answer.reason);
        return;
      }
      // Until the engine says the run has ended, however long it takes.
      const after = await awaitJobsRun(() => mounted.current);
      if (!after || !mounted.current) return;
      setStatus(after);
      noteFailing(after);
      const recorded = after.lastRunMs !== null && after.lastRunMs > (before ?? 0);
      const titled = after.titledTotal !== null && titledBefore !== null ? after.titledTotal - titledBefore : null;
      setMessage(
        !recorded
          ? "The run ended without calling the model."
          : after.state === "failing" && after.lastFailMs === after.lastRunMs
            ? "The run failed."
            : titled !== null
              ? `Ran: ${titled.toLocaleString()} titled.`
              : "Ran.",
      );
    } catch (reason) {
      reportError("jobs:run", "Couldn't run background jobs", reasonText(reason));
    } finally {
      if (mounted.current) setRunning(false);
    }
  };
  const runNowRow = isNew ? null : (
    <Row label="Run now" hint={runBlocked ?? "Instead of waiting for the interval."}>
      <button
        type="button"
        className={ACTION_OUTLINE}
        disabled={running || runBlocked !== null}
        onClick={() => void runNow()}
      >
        {running ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
        {running ? "Running…" : "Run now"}
      </button>
    </Row>
  );

  const lockedNote = Object.entries(locks)
    .filter(([, locked]) => locked)
    .map(([field]) => field);

  return (
    <PanelShell
      title="Background jobs"
      actions={
        <>
          <SaveNote message={message} />
          {isNew ? (
            <button type="button" className={ACTION_OUTLINE} onClick={onCancel}>
              Cancel
            </button>
          ) : !sameDraft(draft, defaultDraft) ? (
            // RESET IS THE DEFAULTS (the owner, 2026-11-03: "on reset it should
            // go to the default setup"): it used to undo only unsaved edits, so
            // a saved change could never be put back. Save applies it.
            <button
              type="button"
              className={ACTION_OUTLINE}
              title="Put the default setup back; Save applies it"
              onClick={() => patch(defaultDraft)}
            >
              Reset
            </button>
          ) : null}
          <button
            type="button"
            className={ACTION_FILLED}
            disabled={(!isNew && !dirty) || saving || draft.model === ""}
            onClick={() => void save()}
          >
            {saving ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            {isNew ? "Create" : "Save"}
          </button>
        </>
      }
      status={
        <>
          <Switch
            label={on ? "Turn the title job off" : "Turn the title job on"}
            on={on}
            disabled={locks.mode}
            onChange={(next) => patchSettings({ mode: next ? (on ? settings.mode : "local") : "off" })}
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
        <div className="mt-3 rounded-md border border-content/10 bg-content/3 pt-2">
          <PickerBar
            harness={draft.harness}
            model={draft.model}
            modelSettings={draft.modelSettings}
            project=""
            harnesses={JOBS_HARNESSES}
            onChange={(harness, model) => patch({ harness, model })}
            onSettingsChange={(modelSettings) => patch({ modelSettings })}
          />
        </div>
        {jobsDefault ? (
          <p className="mt-2 px-1 text-[12px] text-content/45">
            {draft.harness === jobsDefault.harness && draft.model === jobsDefault.model
              ? `This is the default: ${jobsDefault.label}.`
              : `The default is ${jobsDefault.label}; Reset puts it back.`}
          </p>
        ) : null}
      </section>

      <JobsStatusRows status={status} runNow={runNowRow} />

      <Section title="Pace">
        <Row label="Titles per cycle" hint="Model calls per cycle for titling.">
          <NumberField
            label="Titles per cycle"
            value={settings.max_calls}
            min={1}
            max={1000}
            disabled={locks.max_calls}
            onChange={(max_calls) => patchSettings({ max_calls })}
          />
        </Row>
        <Row label="Interval (seconds)" hint="0 = every cycle of the engine's background loop.">
          <NumberField
            label="Interval in seconds"
            value={settings.interval_secs}
            min={0}
            max={86400}
            disabled={locks.interval_secs}
            onChange={(interval_secs) => patchSettings({ interval_secs })}
          />
        </Row>
        {settings.max_calls_per_hour !== null ? (
          <Row
            label="Model calls per hour"
            hint="At most this many in any hour, however short the interval."
          >
            <NumberField
              label="Model calls per hour"
              value={settings.max_calls_per_hour}
              min={1}
              max={MAX_CALLS_PER_HOUR}
              disabled={locks.max_calls_per_hour}
              onChange={(max_calls_per_hour) => patchSettings({ max_calls_per_hour })}
            />
          </Row>
        ) : null}
      </Section>

      {lockedNote.length ? (
        <p className="px-1 text-[12px] text-content/40">
          Pinned by an environment variable, so not editable here: {lockedNote.join(", ")}.
        </p>
      ) : null}
    </PanelShell>
  );
}
