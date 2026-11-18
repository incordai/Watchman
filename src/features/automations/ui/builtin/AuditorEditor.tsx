// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { Clock, LoaderCircle, Search } from "../../../../shared/ui/icons";
import { IS_WIN } from "../../../../platform/tauri/platform";
import type { RecentProject } from "../../../projects/model/recents";
import type { HarnessId } from "../../../sessions/model/session";
import { Switch } from "../../../memory/ui/Switch";
import {
  AUDIT_CADENCES,
  auditOnFor,
  auditPerFolder,
  fetchAudit,
  parseAudit,
  runInsiNow,
  saveAudit,
  type AuditSettings,
  type AuditState,
} from "../../../memory/model/backgroundAgents";
import { sameProject } from "../../../memory/model/proxy";
import { findModel } from "../../../sessions/model/models";
import {
  engineAgent,
  engineChoice,
  engineModel,
  forgetBuiltinSetup,
  recordBuiltinSetup,
  updateBuiltinKind,
} from "../../model/builtinSetups";
import { AUDIT_GUIDELINES } from "../../model/engineGuidelines";
import {
  ACTION_FILLED,
  ACTION_OUTLINE,
  EditorFrame,
  GuidelineBlock,
  NumberField,
  PanelLoading,
  PanelShell,
  PanelUnavailable,
  PickerBar,
  Pill,
  reportUnavailable,
  Row,
  SaveNote,
  SectionTitle,
  TriggerLine,
} from "./panelParts";
import { projectLabel, type BuiltinDefaults } from "./ProxyEditor";
import { AuditorChat } from "./ConsoleChat";
import { GithubConnect } from "./GithubConnect";
import { clearError, reasonText, reportError } from "../../../notifications/model/errorNotices";

/** Stored in the engine's own spelling, so one folder is never listed twice. */
const nativePath = (path: string) => (IS_WIN ? path.replace(/\//g, "\\") : path);

export const auditTriggerLabel = (cadence: string) =>
  `${AUDIT_CADENCES.find((c) => c.value === cadence)?.label ?? cadence} audit`;

interface Draft {
  project: string;
  settings: AuditSettings;
  /** The auditor runs in THIS project (`auditOnFor`); the engine's `enabled` is the master switch. */
  on: boolean;
  /** Whether the engine can switch the auditor for one folder (`auditPerFolder`); a new setup cannot tell yet. */
  perFolder: boolean;
  /** The agent and model the auditor runs on, as the engine resolved them, or as the owner picked. */
  harness: HarnessId;
  model: string;
  /** The checker's model, on the same agent: it checks each finding against the code. */
  checkerModel: string;
  /** No model chosen: the engine picks (its `resolved`), and a save keeps it that way. */
  auto: boolean;
  /** No checker model chosen: the checker runs the auditor's model. */
  checkerAuto: boolean;
  modelSettings: Record<string, string>;
}

/** What the engine runs the auditor on, in the picker's terms (`engineChoice`), from its answer. */
function engineModels(state: AuditState) {
  const { settings, resolved } = state;
  const auditor = engineChoice(resolved?.agent ?? settings.agent, resolved?.model ?? settings.audit_model);
  const checkerName = resolved?.checkerModel || settings.coder_model;
  const modelSettings: Record<string, string> = settings.effort ? { effort: settings.effort } : {};
  return {
    harness: auditor.harness,
    model: auditor.model,
    checkerModel: checkerName ? engineChoice(engineAgent(auditor.harness), checkerName).model : auditor.model,
    auto: settings.audit_model.trim() === "",
    checkerAuto: settings.coder_model.trim() === "",
    modelSettings,
  };
}

/**
 * What the model section says: the model the engine runs when nothing is chosen (named only once the engine has
 * resolved it), or the owner's choice, and the checker's.
 */
function modelNote(draft: Draft, engine: AuditState | null): string {
  const name = (id: string) => findModel(id)?.name ?? id;
  const engineAuto = engine !== null && engine.resolved !== null && engine.settings.audit_model.trim() === "";
  const auditor = !draft.auto
    ? `Your choice: ${name(draft.model)}.`
    : engineAuto
      ? `Automatic: the engine runs ${name(draft.model)}, the top model of the agent you work with in this project (or of the strongest one installed).`
      : "Automatic: the engine picks the model when you save.";
  const checker = draft.checkerAuto
    ? "The checker runs the auditor's model."
    : `The checker runs ${name(draft.checkerModel)}.`;
  return `${auditor} ${checker} Shared by every project the auditor reviews.`;
}

/**
 * A new auditor before the engine has answered: the automation defaults, shown only until the engine's own
 * settings and models replace them (the models and schedule are shared by every audited project).
 */
function newDraft(defaults: BuiltinDefaults): Draft {
  return {
    project: defaults.project,
    settings: parseAudit({}).settings,
    on: true,
    perFolder: true,
    harness: defaults.harness,
    model: defaults.model,
    checkerModel: defaults.model,
    auto: true,
    checkerAuto: true,
    modelSettings: {},
  };
}

/**
 * The auditor set up for one project, in the automation editor's layout. A new
 * one (`folder` null) reaches the engine only when Create is pressed. The models
 * and schedule are one config in the engine, shared by every audited project, and
 * are read from it, so the page shows what the auditor really runs on.
 */
export function AuditorEditor({
  folder,
  defaults,
  cwd,
  recents,
  onSaved,
  onRemoved,
  onCancel,
}: {
  folder: string | null;
  defaults: BuiltinDefaults;
  cwd: string;
  recents: RecentProject[];
  onSaved: (folder: string) => void;
  onRemoved: () => void;
  onCancel: () => void;
}) {
  const isNew = folder === null;
  const [initial, setInitial] = useState<Draft | null>(() => (isNew ? newDraft(defaults) : null));
  const [draft, setDraft] = useState<Draft | null>(initial);
  /** The engine's answer, for what automatic resolves to. */
  const [engine, setEngine] = useState<AuditState | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [insiBusy, setInsiBusy] = useState(false);
  const [insiNote, setInsiNote] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    // For this project: automatic follows the agent its sessions run (engine `audit::auditor_now_in`).
    fetchAudit(folder ?? undefined)
      .then((state) => {
        if (!alive) return;
        // The engine is the one source for the models and the shared settings, for a new project too.
        const start: Draft = {
          ...newDraft(defaults),
          ...(folder === null
            ? {}
            : { project: folder, on: auditOnFor(state.settings, folder), perFolder: auditPerFolder(state.settings) }),
          settings: state.settings,
          ...engineModels(state),
        };
        setEngine(state);
        setInitial(start);
        // A project already picked for a new setup stays picked.
        setDraft((before) => (folder === null && before ? { ...start, project: before.project } : start));
        clearError("auditor:load");
      })
      .catch((reason: unknown) => {
        if (!alive) return;
        setUnavailable(true);
        reportUnavailable("auditor:load", "the auditor", reason);
      });
    return () => {
      alive = false;
    };
    // `defaults` only seeds fields the engine does not keep; a new folder reloads.
  }, [folder]);

  if (unavailable && !draft) {
    return (
      <PanelShell title="Auditor">
        <PanelUnavailable what="the auditor" />
      </PanelShell>
    );
  }
  if (!draft || !initial) return <PanelLoading label="Loading the auditor…" />;

  const settings = draft.settings;
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const canSave = draft.project !== "" && draft.model !== "" && (isNew || dirty);
  const patch = (next: Partial<Draft>) => {
    setMessage(null);
    setDraft({ ...draft, ...next });
  };
  const patchSettings = (next: Partial<AuditSettings>) =>
    patch({ settings: { ...settings, ...next } });

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      // The engine's current copy, so another project's setup saved since is kept.
      const fresh = (await fetchAudit()).settings;
      if (isNew && fresh.folders.some((f) => sameProject(f, draft.project))) {
        throw new Error("The auditor already reviews this project.");
      }
      const stored = isNew ? nativePath(draft.project) : draft.project;
      const folders = fresh.folders.some((f) => f === stored) ? fresh.folders : [...fresh.folders, stored];
      // THIS project's switch. With the engine's per-folder switch, turning it
      // on while the auditor is off everywhere wakes this project only, and
      // turning it off leaves the others running. An engine without it has
      // one switch for every project, and the editor says so.
      const perFolder = auditPerFolder(fresh) || (isNew && fresh.folders.length === 0);
      const others = folders.filter((f) => f !== stored);
      const enabled = perFolder ? fresh.enabled || draft.on : settings.enabled;
      const pausedOthers =
        perFolder && !fresh.enabled && draft.on ? others : others.filter((f) => (fresh.paused_folders ?? []).includes(f));
      const next = await saveAudit({
        ...settings,
        folders,
        enabled,
        paused_folders: perFolder ? [...pausedOthers, ...(draft.on ? [] : [stored])] : fresh.paused_folders,
        extra: fresh.extra,
        // A new setup has not read the engine's limit: keep the one set for every project.
        insi_daily_minutes: settings.insi_daily_minutes ?? fresh.insi_daily_minutes,
        source: "cli",
        // Automatic stays automatic: blank, so the engine keeps picking (`audit::auditor_now`, `checker_model`).
        agent: draft.auto ? fresh.agent : engineAgent(draft.harness),
        audit_model: draft.auto ? "" : engineModel(draft.model),
        coder_model: draft.checkerAuto ? "" : engineModel(draft.checkerModel),
        effort: draft.modelSettings.effort ?? "",
      });
      recordBuiltinSetup({
        kind: "auditor",
        project: stored,
        harness: draft.harness,
        model: draft.model,
        modelSettings: draft.modelSettings,
        enabled: auditOnFor(next.settings, stored),
        trigger: auditTriggerLabel(next.settings.cadence),
      });
      // The schedule is one setting for every project the auditor reviews;
      // whether each is on is its own, unless this engine cannot say.
      updateBuiltinKind("auditor", {
        ...(auditPerFolder(next.settings) ? {} : { enabled: next.settings.enabled }),
        trigger: auditTriggerLabel(next.settings.cadence),
      });
      // What the engine now runs on: an automatic choice resolves only there.
      const after = await fetchAudit(stored);
      setEngine(after);
      const saved = {
        ...draft,
        project: stored,
        settings: after.settings,
        on: auditOnFor(after.settings, stored),
        perFolder: auditPerFolder(after.settings),
        ...engineModels(after),
      };
      setInitial(saved);
      setDraft(saved);
      setMessage(isNew ? "Auditor created." : "Saved.");
      clearError("auditor:save");
      onSaved(stored);
    } catch (reason) {
      reportError("auditor:save", isNew ? "Couldn't create the auditor" : "Couldn't save the auditor", reasonText(reason));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!folder) return;
    if (!window.confirm(`Stop auditing “${projectLabel(folder)}”?`)) return;
    setSaving(true);
    setMessage(null);
    try {
      const fresh = (await fetchAudit()).settings;
      const folders = fresh.folders.filter((f) => f !== folder);
      await saveAudit({
        ...fresh,
        folders,
        enabled: folders.length > 0 && fresh.enabled,
        paused_folders: fresh.paused_folders === null ? null : fresh.paused_folders.filter((f) => f !== folder),
      });
      forgetBuiltinSetup("auditor", folder);
      clearError("auditor:remove");
      onRemoved();
    } catch (reason) {
      reportError("auditor:remove", "Couldn't stop auditing this project", reasonText(reason));
      setSaving(false);
    }
  };

  return (
    <EditorFrame
      title="Auditor"
      enabled={draft.perFolder ? draft.on : settings.enabled}
      enabledLabel={draft.perFolder ? "the auditor for this project" : "the auditor for every project"}
      onEnabledChange={(enabled) => (draft.perFolder ? patch({ on: enabled }) : patchSettings({ enabled }))}
      project={draft.project}
      isNew={isNew}
      cwd={cwd}
      recents={recents}
      onPickProject={(path) => patch({ project: path })}
      removeLabel="Stop auditing this project"
      onRemove={isNew ? undefined : () => void remove()}
      chatLabel="Findings: the auditor and the checker"
      chat={
        isNew ? undefined : (
          <AuditorChat folder={draft.project} harness={draft.harness} model={draft.model} />
        )
      }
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
            disabled={!canSave || saving}
            onClick={() => void save()}
          >
            {saving ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            {isNew ? "Create" : "Save"}
          </button>
        </>
      }
    >
      <section>
        <SectionTitle>Triggers</SectionTitle>
        <div className="mt-3 rounded-md border border-content/10">
          <ul className="px-3 py-1.5">
            <li>
              <TriggerLine icon={<Clock className="size-3.5" strokeWidth={1.75} />}>
                <span>Audits changed files</span>
                <Pill
                  label="Cadence"
                  value={settings.cadence}
                  options={AUDIT_CADENCES}
                  onChange={(cadence) => patchSettings({ cadence })}
                />
                <span>up to</span>
                <NumberField
                  label="Files per run"
                  value={settings.budget}
                  min={1}
                  max={200}
                  onChange={(budget) => patchSettings({ budget })}
                />
                <span>files per run</span>
              </TriggerLine>
            </li>
            <li>
              <TriggerLine icon={<Search className="size-3.5" strokeWidth={1.75} />}>
                <span>A file is audited once it has been left alone for</span>
                <NumberField
                  label="Settle in minutes"
                  value={settings.settle_minutes}
                  min={0}
                  max={1440}
                  onChange={(settle_minutes) => patchSettings({ settle_minutes })}
                />
                <span>minutes</span>
              </TriggerLine>
            </li>
          </ul>
        </div>
        <p className="mt-2 px-1 text-[11px] text-content/35">
          The schedule is shared by every project the auditor reviews.
        </p>
      </section>

      <section>
        <SectionTitle>Instructions</SectionTitle>
        <div className="mt-3 divide-y divide-content/8 rounded-md border border-content/10">
          {AUDIT_GUIDELINES.map((guideline) => (
            <GuidelineBlock key={guideline.source} guideline={guideline} />
          ))}
        </div>
      </section>

      <section>
        <SectionTitle>Model</SectionTitle>
        <div className="mt-3 rounded-md border border-content/10 pt-2">
          <PickerBar
            harness={draft.harness}
            model={draft.model}
            modelSettings={draft.modelSettings}
            project={draft.project}
            label="Auditor"
            checker={{
              model: draft.checkerModel,
              onChange: (checkerModel) => patch({ checkerModel, checkerAuto: false }),
            }}
            onChange={(harness, model) =>
              patch({
                harness,
                model,
                auto: false,
                // The checker runs on the same agent, so a new agent puts it back on the auditor's model.
                ...(harness !== draft.harness ? { checkerModel: model, checkerAuto: true } : {}),
              })
            }
            onSettingsChange={(modelSettings) => patch({ modelSettings })}
          />
        </div>
        <p className="mt-2 px-1 text-[11px] text-content/35">
          {modelNote(draft, engine)}{" "}
          {!draft.auto || !draft.checkerAuto ? (
            <button
              type="button"
              className="underline decoration-content/25 underline-offset-2 hover:text-content/60"
              onClick={() => patch({ auto: true, checkerAuto: true })}
            >
              Use automatic
            </button>
          ) : null}
        </p>
      </section>

      <section>
        <SectionTitle>Review</SectionTitle>
        <div className="mt-3 divide-y divide-content/7 rounded-md border border-content/10">
          <Row
            label="Model reads the code"
            hint="On: the auditor's model also reads each changed file. Off: only the static checks run (function size, complexity, import cycles), with no model use."
          >
            <Switch
              label="Model reads the code"
              on={settings.llm_enabled}
              onChange={(llm_enabled) => patchSettings({ llm_enabled })}
            />
          </Row>
          <Row
            label="Rounds"
            hint="Exchanges between the auditor and the checker on one finding before it comes to you."
          >
            <NumberField
              label="Rounds"
              value={settings.max_rounds}
              min={1}
              max={20}
              onChange={(max_rounds) => patchSettings({ max_rounds })}
            />
          </Row>
        </div>
        <p className="mt-2 px-1 text-[11px] text-content/35">
          Confirmed findings go to the project's coding agent at its next turn, and to Insi. Shared by every project
          the auditor reviews.
        </p>
      </section>

      <GithubConnect />

      {settings.insi_daily_minutes !== null && (
        <section>
          <SectionTitle>Insi</SectionTitle>
          <div className="mt-3 divide-y divide-content/7 rounded-md border border-content/10">
            <Row
              label="Daily limit"
              hint="Agent minutes Insi may use in each project per day, at night or when you run it. 0 turns Insi off."
            >
              <NumberField
                label="Insi minutes per day"
                value={settings.insi_daily_minutes}
                min={0}
                max={1440}
                onChange={(insi_daily_minutes) => patchSettings({ insi_daily_minutes })}
              />
            </Row>
            {!isNew && folder !== null && (
              <Row
                label="Run now"
                hint={
                  insiNote ??
                  "Insi studies this project, tries up to two fixes with tests fixed first, and keeps only what passes: a draft pull request or a local branch, never merged."
                }
              >
                <button
                  type="button"
                  className={ACTION_OUTLINE}
                  disabled={insiBusy || !draft.on}
                  onClick={async () => {
                    setInsiBusy(true);
                    try {
                      const answer = await runInsiNow(folder);
                      setInsiNote(typeof answer.note === "string" ? answer.note : "Insi is running");
                    } catch (e) {
                      setInsiNote(reasonText(e));
                    } finally {
                      setInsiBusy(false);
                    }
                  }}
                >
                  Run Insi now
                </button>
              </Row>
            )}
          </div>
          <p className="mt-2 px-1 text-[11px] text-content/35">
            The limit is shared by every project the auditor reviews; each project has its own minutes.
          </p>
        </section>
      )}
    </EditorFrame>
  );
}
