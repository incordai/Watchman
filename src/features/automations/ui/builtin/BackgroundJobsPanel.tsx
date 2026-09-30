import { useEffect, useState } from "react";
import { LoaderCircle } from "../../../../shared/ui/icons";
import type { HarnessId } from "../../../sessions/model/session";
import { Switch } from "../../../memory/ui/Switch";
import {
  fetchJobs,
  parseJobs,
  saveJobs,
  type JobsSettings,
} from "../../../memory/model/backgroundAgents";
import {
  engineAgent,
  engineModel,
  findBuiltinSetup,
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

const JOBS_TRIGGER = "Between sessions";

/**
 * The engine's background jobs, "the dreamer": between sessions it titles and
 * rolls up conversations so memory stays searchable. One setup for every project.
 * A new one is edited entirely in Watchman and reaches the engine only when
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
  const fresh = (): Draft => ({
    settings: { ...parseJobs({}).settings, mode: "local" },
    harness: defaults.harness,
    model: defaults.model,
    modelSettings: {},
  });
  const [initial, setInitial] = useState<Draft | null>(() => (isNew ? fresh() : null));
  const [draft, setDraft] = useState<Draft | null>(initial);
  const [locks, setLocks] = useState<Record<string, boolean>>({});
  const [unavailable, setUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(false);

  useEffect(() => {
    if (isNew) return;
    let alive = true;
    fetchJobs()
      .then((state) => {
        if (!alive) return;
        const local = findBuiltinSetup("jobs", "");
        const start: Draft = {
          ...fresh(),
          settings: state.settings,
          ...(local
            ? { harness: local.harness, model: local.model, modelSettings: local.modelSettings }
            : {}),
        };
        setLocks(state.locks);
        setInitial(start);
        setDraft(start);
        clearError("jobs:load");
      })
      .catch((reason: unknown) => {
        if (!alive) return;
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
  const on = settings.mode !== "off";
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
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
          ? {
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
        enabled: next.settings.mode !== "off",
        trigger: JOBS_TRIGGER,
      });
      const saved = { ...draft, settings: next.settings };
      setLocks(next.locks);
      setInitial(saved);
      setDraft(saved);
      setMessage(isNew ? "Background jobs created." : "Saved.");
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
          ) : dirty ? (
            <button type="button" className={ACTION_OUTLINE} onClick={() => setDraft(initial)}>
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
            label={on ? "Turn background jobs off" : "Turn background jobs on"}
            on={on}
            disabled={locks.mode}
            onChange={(next) => patchSettings({ mode: next ? "local" : "off" })}
          />
          <span>{on ? "Active" : "Inactive"}</span>
          <span aria-hidden className="ml-2 h-3 w-px bg-content/15" />
          <span className="truncate">
            Titles and rolls up your conversations between sessions so memory stays searchable.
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
            onChange={(harness, model) => patch({ harness, model })}
            onSettingsChange={(modelSettings) => patch({ modelSettings })}
          />
        </div>
      </section>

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
        <Row label="Interval (seconds)" hint="0 = automatic (5× the engine's core loop).">
          <NumberField
            label="Interval in seconds"
            value={settings.interval_secs}
            min={0}
            max={86400}
            disabled={locks.interval_secs}
            onChange={(interval_secs) => patchSettings({ interval_secs })}
          />
        </Row>
      </Section>

      <Section
        title="Rollup depth"
        aside={
          <button
            type="button"
            onClick={() => setAdvanced((open) => !open)}
            className="text-[11px] text-content/45 hover:text-content"
          >
            {advanced ? "Hide" : "Show advanced"}
          </button>
        }
      >
        {advanced ? (
          <>
            <Row label="Characters per turn">
              <NumberField
                label="Characters per turn"
                value={settings.rollup_line_chars}
                min={40}
                max={4000}
                onChange={(rollup_line_chars) => patchSettings({ rollup_line_chars })}
              />
            </Row>
            <Row label="Turns sampled">
              <NumberField
                label="Turns sampled"
                value={settings.rollup_max_turns}
                min={1}
                max={2000}
                onChange={(rollup_max_turns) => patchSettings({ rollup_max_turns })}
              />
            </Row>
            <Row label="Total characters">
              <NumberField
                label="Total characters"
                value={settings.rollup_max_chars}
                min={500}
                max={200000}
                onChange={(rollup_max_chars) => patchSettings({ rollup_max_chars })}
              />
            </Row>
          </>
        ) : (
          <p className="px-4 py-2.5 text-[12px] text-content/45">
            {settings.rollup_line_chars} characters per turn · {settings.rollup_max_turns} turns
            sampled · {settings.rollup_max_chars.toLocaleString()} characters in total
          </p>
        )}
      </Section>

      {lockedNote.length ? (
        <p className="px-1 text-[12px] text-content/40">
          Pinned by an environment variable, so not editable here: {lockedNote.join(", ")}.
        </p>
      ) : null}
    </PanelShell>
  );
}
