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
import { JobModelSummary } from "../../../settings/ui/AgentModelsSettings";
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
  Pill,
  reportUnavailable,
  Row,
  SaveNote,
  SectionTitle,
  TriggerLine,
} from "./panelParts";
import { projectLabel, type BuiltinDefaults } from "./ProxyEditor";
import { AuditorChat } from "./ConsoleChat";
import { InsiErrorsTab } from "./InsiErrorsTab";
import { InsiChecks, InsiIssues, InsiResearch, useInsiReport } from "./InsiReport";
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
  /** No model chosen: the engine picks (its `resolved`), and a save keeps it that way. */
  auto: boolean;
  modelSettings: Record<string, string>;
}

/**
 * What the engine runs the auditor on, in the picker's terms (`engineChoice`), from its answer. The checker runs the
 * auditor's own model (the owner, 2026-11-19: "remove the old checker model"): there is no second choice.
 */
function engineModels(state: AuditState) {
  const { settings, resolved } = state;
  const auditor = engineChoice(resolved?.agent ?? settings.agent, resolved?.model ?? settings.audit_model);
  const modelSettings: Record<string, string> = settings.effort ? { effort: settings.effort } : {};
  return {
    harness: auditor.harness,
    model: auditor.model,
    auto: settings.audit_model.trim() === "",
    modelSettings,
  };
}

/** The Auditor page's tabs, in order (the owner, 2026-11-20): what was found first, the settings last. */
type AuditorView = "findings" | "errors" | "checks" | "research" | "issues" | "settings";
const AUDITOR_VIEWS: { id: AuditorView; label: string }[] = [
  { id: "findings", label: "Findings" },
  { id: "errors", label: "Runtime errors" },
  { id: "checks", label: "Insi checks" },
  { id: "research", label: "Research and development" },
  { id: "issues", label: "Issues Insi worked" },
  { id: "settings", label: "Settings" },
];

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
    auto: true,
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
  const [unavailable, setUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [insiBusy, setInsiBusy] = useState(false);
  const [insiNote, setInsiNote] = useState<string | null>(null);
  /** The page's tab: what was found first, the settings last (the owner, 2026-11-20). */
  const [view, setView] = useState<AuditorView>("findings");
  // Read again each time a tab is opened, so the latest run always shows.
  const insi = useInsiReport(folder ?? "", view);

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
  // Research shows only while Insi's research is on (`insi_research`).
  const pageTabs = AUDITOR_VIEWS.filter((tab) => tab.id !== "research" || settings.insi_research === true);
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
        // Automatic stays automatic: blank, so the engine keeps picking (`audit::auditor_now`).
        agent: draft.auto ? fresh.agent : engineAgent(draft.harness),
        audit_model: draft.auto ? "" : engineModel(draft.model),
        // No separate checker model (the owner, 2026-11-19): blank, so the checker runs the auditor's model.
        coder_model: "",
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
      reportError("auditor:save", isNew ? "Couldn't create the auditor" : "Couldn't save the auditor", { say: "Your auditor settings were not saved. Try again.", details: reasonText(reason) });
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
      reportError("auditor:remove", "Couldn't stop auditing this project", { say: "The auditor is still on for this project. Try again.", details: reasonText(reason) });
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
      {/* THE AUDITOR PAGE'S TABS (the owner, 2026-11-20): what the auditor and Insi found comes first; the settings
          are last. A new setup has nothing found yet, so it opens on its settings. */}
      {!isNew ? (
        <div role="tablist" aria-label="Auditor" className="flex flex-wrap items-center gap-1 text-[12px] text-content/50">
          {pageTabs.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={view === id}
              onClick={() => setView(id)}
              className={`h-7 rounded-md px-2.5 ${view === id ? "bg-selection text-content" : "hover:bg-content/5 hover:text-content"}`}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      {view === "findings" && !isNew ? (
        <div className="rounded-md border border-content/10">
          <AuditorChat folder={draft.project} harness={draft.harness} model={draft.model} />
        </div>
      ) : null}
      {view === "errors" && !isNew && folder !== null ? <InsiErrorsTab folder={folder} /> : null}
      {view === "checks" && !isNew ? <InsiChecks report={insi.report} problem={insi.problem} /> : null}
      {view === "research" && !isNew ? <InsiResearch report={insi.report} problem={insi.problem} /> : null}
      {view === "issues" && !isNew ? <InsiIssues report={insi.report} problem={insi.problem} /> : null}
      {view === "settings" || isNew ? (
      <>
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
        {/* The model is chosen in Settings, never here (the owner, 2026-11-20): this page only says what runs. */}
        <div className="mt-3">
          <JobModelSummary job="auditor" />
        </div>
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
            {settings.insi_research !== null && (
              <Row
                label="Research"
                hint="Off: Insi runs your tests with no model, and uses the auditor's model only to fix a failing check or work on a GitHub issue. On: it also researches the project and proposes new work."
              >
                <Switch
                  label="Insi research"
                  on={settings.insi_research}
                  onChange={(insi_research) => patchSettings({ insi_research })}
                />
              </Row>
            )}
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
      </>
      ) : null}
    </EditorFrame>
  );
}
