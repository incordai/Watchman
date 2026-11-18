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
} from "../../../memory/model/backgroundAgents";
import { sameProject } from "../../../memory/model/proxy";
import {
  engineAgent,
  engineModel,
  findBuiltinSetup,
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
  harness: HarnessId;
  model: string;
  fixerModel: string;
  modelSettings: Record<string, string>;
}

/** A new auditor, filled from the automation defaults: nothing is read from the engine. */
function newDraft(defaults: BuiltinDefaults): Draft {
  return {
    project: defaults.project,
    settings: parseAudit({}).settings,
    on: true,
    perFolder: true,
    harness: defaults.harness,
    model: defaults.model,
    fixerModel: defaults.model,
    modelSettings: {},
  };
}

/**
 * The auditor set up for one project, in the automation editor's layout. A new
 * one (`folder` null) is edited entirely in Watchman and reaches the engine only
 * when Create is pressed. Schedule, models and the test command are one config in
 * the engine, shared by every audited project, and say so.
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
  const [suggestedTest, setSuggestedTest] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [insiBusy, setInsiBusy] = useState(false);
  const [insiNote, setInsiNote] = useState<string | null>(null);

  useEffect(() => {
    if (folder === null) return;
    let alive = true;
    fetchAudit()
      .then((state) => {
        if (!alive) return;
        const local = findBuiltinSetup("auditor", folder);
        const start: Draft = {
          ...newDraft(defaults),
          project: folder,
          settings: state.settings,
          on: auditOnFor(state.settings, folder),
          perFolder: auditPerFolder(state.settings),
          ...(local
            ? {
                harness: local.harness,
                model: local.model,
                fixerModel: local.fixerModel ?? local.model,
                modelSettings: local.modelSettings,
              }
            : {}),
        };
        setSuggestedTest(state.suggestedTestCommand);
        setInitial(start);
        setDraft(start);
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
  const canApply = settings.test_command.trim() !== "";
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
        agent: engineAgent(draft.harness),
        audit_model: engineModel(draft.model),
        coder_model: engineModel(draft.fixerModel),
        effort: draft.modelSettings.effort ?? "",
      });
      recordBuiltinSetup({
        kind: "auditor",
        project: stored,
        harness: draft.harness,
        model: draft.model,
        fixerModel: draft.fixerModel,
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
      const saved = {
        ...draft,
        project: stored,
        settings: next.settings,
        on: auditOnFor(next.settings, stored),
        perFolder: auditPerFolder(next.settings),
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
      chatLabel="Findings: the auditor and the fixer"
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
            fixer={{ model: draft.fixerModel, onChange: (fixerModel) => patch({ fixerModel }) }}
            onChange={(harness, model) =>
              patch({
                harness,
                model,
                // The fixer runs on the same CLI, so a new CLI resets it.
                ...(harness !== draft.harness ? { fixerModel: model } : {}),
              })
            }
            onSettingsChange={(modelSettings) => patch({ modelSettings })}
          />
        </div>
        <p className="mt-2 px-1 text-[11px] text-content/35">
          The models are shared by every project the auditor reviews.
        </p>
      </section>

      <section>
        <SectionTitle>Fixes</SectionTitle>
        <div className="mt-3 divide-y divide-content/7 rounded-md border border-content/10">
          <div className="px-4 py-2.5">
            <label className="block text-[12px] text-content/75" htmlFor="audit-test-command">
              Test command
            </label>
            <p className="mt-0.5 text-[11px] leading-snug text-content/40">
              Runs after every applied fix; if it fails, the fix is reverted and left for you. It must
              run the tests: a build alone only proves the code compiles, and a wrong fix compiles fine.
              {suggestedTest ? ` This project looks like “${suggestedTest}”.` : ""}
            </p>
            <input
              id="audit-test-command"
              value={settings.test_command}
              placeholder={suggestedTest ?? "e.g. cargo test"}
              spellCheck={false}
              onChange={(event) => patchSettings({ test_command: event.target.value })}
              className="mt-2 h-7 w-full max-w-md rounded-md border border-content/10 bg-transparent px-2 font-mono text-[12px] text-content outline-none select-text placeholder:text-content/35 focus:border-content/25"
            />
          </div>
          <Row
            label="Auto-apply fixes"
            hint={
              canApply
                ? "The fixer applies approved findings itself; reverted if the tests fail."
                : "Set a test command to enable."
            }
          >
            <Switch
              label="Auto-apply fixes"
              on={settings.auto_apply && canApply}
              disabled={!canApply}
              onChange={(auto_apply) => patchSettings({ auto_apply })}
            />
          </Row>
          <Row label="Max rounds" hint="Auditor and fixer exchanges before a finding comes to you.">
            <NumberField
              label="Max rounds"
              value={settings.max_rounds}
              min={1}
              max={20}
              onChange={(max_rounds) => patchSettings({ max_rounds })}
            />
          </Row>
        </div>
        <p className="mt-2 px-1 text-[11px] text-content/35">
          Shared by every project the auditor reviews.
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
