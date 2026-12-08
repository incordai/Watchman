// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import {
  AlertCircle,
  Check,
  CircleAlert,
  Clock,
  LoaderCircle,
  Play,
  Plus,
  RotateCcw,
  Search,
  Settings,
  Shield,
  Sparkles,
  Wrench,
  X,
} from "../../../../shared/ui/icons";
import { IS_WIN } from "../../../../platform/tauri/platform";
import type { RecentProject } from "../../../projects/model/recents";
import type { HarnessId } from "../../../sessions/model/session";
import { Switch } from "../../../memory/ui/Switch";
import {
  AUDIT_CADENCES,
  AUDIT_PAIRING_POLICIES,
  auditOnFor,
  auditPerFolder,
  fetchAudit,
  parseAudit,
  runInsiNow,
  saveAudit,
  type AuditPairingPolicy,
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
const AUDITOR_VIEWS: { id: AuditorView; label: string; icon: typeof CircleAlert }[] = [
  { id: "findings", label: "Findings", icon: CircleAlert },
  { id: "errors", label: "Runtime errors", icon: AlertCircle },
  { id: "checks", label: "Insi checks", icon: Shield },
  { id: "research", label: "Research and development", icon: Sparkles },
  { id: "issues", label: "Issues Insi worked", icon: Wrench },
  { id: "settings", label: "Settings", icon: Settings },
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

function buildAuditSavePayload(draft: Draft, fresh: AuditSettings, isNew: boolean) {
  if (isNew && fresh.folders.some((f) => sameProject(f, draft.project))) {
    throw new Error("The auditor already reviews this project.");
  }
  const settings = draft.settings;
  const stored = isNew ? nativePath(draft.project) : draft.project;
  const folders = fresh.folders.some((f) => f === stored) ? fresh.folders : [...fresh.folders, stored];
  const perFolder = auditPerFolder(fresh) || (isNew && fresh.folders.length === 0);
  const others = folders.filter((f) => f !== stored);
  const enabled = perFolder ? fresh.enabled || draft.on : settings.enabled;
  const pausedOthers =
    perFolder && !fresh.enabled && draft.on ? others : others.filter((f) => (fresh.paused_folders ?? []).includes(f));
  const payload: AuditSettings = {
    ...settings,
    folders,
    enabled,
    paused_folders: perFolder ? [...pausedOthers, ...(draft.on ? [] : [stored])] : fresh.paused_folders,
    extra: fresh.extra,
    insi_daily_minutes: settings.insi_daily_minutes ?? fresh.insi_daily_minutes,
    source: "cli",
    agent: draft.auto ? fresh.agent : engineAgent(draft.harness),
    audit_model: draft.auto ? "" : engineModel(draft.model),
    coder_model: "",
    effort: draft.modelSettings.effort ?? "",
  };
  return { stored, payload };
}

async function persistAuditorDraft(draft: Draft, isNew: boolean): Promise<Draft> {
  const fresh = (await fetchAudit()).settings;
  const { stored, payload } = buildAuditSavePayload(draft, fresh, isNew);
  const next = await saveAudit(payload);
  recordBuiltinSetup({
    kind: "auditor",
    project: stored,
    harness: draft.harness,
    model: draft.model,
    modelSettings: draft.modelSettings,
    enabled: auditOnFor(next.settings, stored),
    trigger: auditTriggerLabel(next.settings.cadence),
  });
  updateBuiltinKind("auditor", {
    ...(auditPerFolder(next.settings) ? {} : { enabled: next.settings.enabled }),
    trigger: auditTriggerLabel(next.settings.cadence),
  });
  const after = await fetchAudit(stored);
  return {
    ...draft,
    project: stored,
    settings: after.settings,
    on: auditOnFor(after.settings, stored),
    perFolder: auditPerFolder(after.settings),
    ...engineModels(after),
  };
}

async function stopAuditingFolder(folder: string) {
  const fresh = (await fetchAudit()).settings;
  const folders = fresh.folders.filter((f) => f !== folder);
  await saveAudit({
    ...fresh,
    folders,
    enabled: folders.length > 0 && fresh.enabled,
    paused_folders: fresh.paused_folders === null ? null : fresh.paused_folders.filter((f) => f !== folder),
  });
  forgetBuiltinSetup("auditor", folder);
}

function useAuditorDraft(folder: string | null, defaults: BuiltinDefaults) {
  const isNew = folder === null;
  const [initial, setInitial] = useState<Draft | null>(() => (isNew ? newDraft(defaults) : null));
  const [draft, setDraft] = useState<Draft | null>(initial);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let alive = true;
    fetchAudit(folder ?? undefined)
      .then((state) => {
        if (!alive) return;
        const start: Draft = {
          ...newDraft(defaults),
          ...(folder === null
            ? {}
            : { project: folder, on: auditOnFor(state.settings, folder), perFolder: auditPerFolder(state.settings) }),
          settings: state.settings,
          ...engineModels(state),
        };
        setInitial(start);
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
  }, [folder]);

  return { initial, setInitial, draft, setDraft, unavailable };
}

function AuditorTriggersAndReview({
  settings,
  onPatch,
}: {
  settings: AuditSettings;
  onPatch: (next: Partial<AuditSettings>) => void;
}) {
  return (
    <>
      <section>
        <SectionTitle>Triggers</SectionTitle>
        <div className="mt-3 rounded-md border border-content/10">
          <ul className="px-3 py-1.5">
            <li>
              <TriggerLine icon={<Clock className="size-3.5" strokeWidth={1.75} />}>
                <span>Audits changed files</span>
                <Pill label="Cadence" value={settings.cadence} options={AUDIT_CADENCES} onChange={(cadence) => onPatch({ cadence })} />
                <span>up to</span>
                <NumberField label="Files per run" value={settings.budget} min={1} max={200} onChange={(budget) => onPatch({ budget })} />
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
                  onChange={(settle_minutes) => onPatch({ settle_minutes })}
                />
                <span>minutes</span>
              </TriggerLine>
            </li>
          </ul>
        </div>
        <p className="mt-2 px-1 text-[11px] text-content/35">The schedule is shared by every project the auditor reviews.</p>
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
            <Switch label="Model reads the code" on={settings.llm_enabled} onChange={(llm_enabled) => onPatch({ llm_enabled })} />
          </Row>
          <Row label="Rounds" hint="Exchanges between the auditor and the checker on one finding before it comes to you.">
            <NumberField label="Rounds" value={settings.max_rounds} min={1} max={20} onChange={(max_rounds) => onPatch({ max_rounds })} />
          </Row>
          <Row
            label="Pairing policy"
            hint="Supports both same-vendor tiered (e.g. stronger auditor + faster coder) and cross-family auditing."
          >
            <Pill
              label="Pairing policy"
              value={settings.pairing_policy ?? "same_vendor_tiered"}
              options={AUDIT_PAIRING_POLICIES}
              onChange={(pairing_policy) => onPatch({ pairing_policy: pairing_policy as AuditPairingPolicy })}
            />
          </Row>
          <Row
            label="Cold unanchored audit"
            hint="Auditor reads code fresh without the worker's chain-of-thought narrative to eliminate confirmation bias."
          >
            <Switch
              label="Cold unanchored audit"
              on={settings.cold_unanchored ?? true}
              onChange={(cold_unanchored) => onPatch({ cold_unanchored })}
            />
          </Row>
        </div>
        <p className="mt-2 px-1 text-[11px] text-content/35">
          Confirmed findings go to the project's coding agent at its next turn, and to Insi. Shared by every project the auditor reviews.
        </p>
      </section>
    </>
  );
}

function AuditorInsiSection({
  settings,
  folder,
  isNew,
  on,
  onPatch,
}: {
  settings: AuditSettings;
  folder: string | null;
  isNew: boolean;
  on: boolean;
  onPatch: (next: Partial<AuditSettings>) => void;
}) {
  const [insiBusy, setInsiBusy] = useState(false);
  const [insiNote, setInsiNote] = useState<string | null>(null);
  return (
    <section>
      <SectionTitle>Insi</SectionTitle>
      <div className="mt-3 divide-y divide-content/7 rounded-md border border-content/10">
        <Row
          label="Daily limit"
          hint="Agent minutes Insi may use in each project per day, at night or when you run it. 0 turns Insi off."
        >
          <NumberField
            label="Insi minutes per day"
            value={settings.insi_daily_minutes ?? 60}
            min={0}
            max={1440}
            onChange={(insi_daily_minutes) => onPatch({ insi_daily_minutes })}
          />
        </Row>
        <Row
          label="Research"
          hint="Off: Insi runs your tests with no model, and uses the auditor's model only to fix a failing check or work on a GitHub issue. On: it also researches the project and proposes new work."
        >
          <Switch label="Insi research" on={settings.insi_research ?? false} onChange={(insi_research) => onPatch({ insi_research })} />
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
              disabled={insiBusy || !on}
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
              {insiBusy ? <LoaderCircle className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
              Run Insi now
            </button>
          </Row>
        )}
      </div>
      <p className="mt-2 px-1 text-[11px] text-content/35">
        The limit is shared by every project the auditor reviews; each project has its own minutes.
      </p>
    </section>
  );
}

function AuditorReportView({
  view,
  isNew,
  folder,
  draft,
  insi,
  onPatch,
}: {
  view: AuditorView;
  isNew: boolean;
  folder: string | null;
  draft: Draft;
  insi: ReturnType<typeof useInsiReport>;
  onPatch: (next: Partial<AuditSettings>) => void;
}) {
  if (view === "settings" || isNew) {
    return (
      <>
        <AuditorTriggersAndReview settings={draft.settings} onPatch={onPatch} />
        <GithubConnect />
        <AuditorInsiSection settings={draft.settings} folder={folder} isNew={isNew} on={draft.on} onPatch={onPatch} />
      </>
    );
  }
  if (view === "findings") {
    return (
      <div className="rounded-md border border-content/10">
        <AuditorChat folder={draft.project} harness={draft.harness} model={draft.model} />
      </div>
    );
  }
  if (view === "errors" && folder !== null) return <InsiErrorsTab folder={folder} />;
  if (view === "checks") return <InsiChecks report={insi.report} problem={insi.problem} />;
  if (view === "research") return <InsiResearch report={insi.report} problem={insi.problem} />;
  if (view === "issues") return <InsiIssues report={insi.report} problem={insi.problem} />;
  return null;
}

function AuditorFrameActions({
  message,
  isNew,
  dirty,
  canSave,
  saving,
  onCancel,
  onReset,
  onSave,
}: {
  message: string | null;
  isNew: boolean;
  dirty: boolean;
  canSave: boolean;
  saving: boolean;
  onCancel: () => void;
  onReset: () => void;
  onSave: () => void;
}) {
  return (
    <>
      <SaveNote message={message} />
      {isNew ? (
        <button type="button" className={ACTION_OUTLINE} onClick={onCancel}>
          <X className="size-3.5" />
          Cancel
        </button>
      ) : dirty ? (
        <button type="button" className={ACTION_OUTLINE} onClick={onReset}>
          <RotateCcw className="size-3.5" />
          Reset
        </button>
      ) : null}
      <button type="button" className={ACTION_FILLED} disabled={!canSave || saving} onClick={onSave}>
        {saving ? (
          <LoaderCircle className="size-3.5 animate-spin" />
        ) : isNew ? (
          <Plus className="size-3.5" />
        ) : (
          <Check className="size-3.5" />
        )}
        {isNew ? "Create" : "Save"}
      </button>
    </>
  );
}

function AuditorTabStrip({
  tabs,
  view,
  onSelect,
}: {
  tabs: readonly { id: AuditorView; label: string; icon: typeof CircleAlert }[];
  view: AuditorView;
  onSelect: (id: AuditorView) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Auditor"
      className="inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-content/10 bg-content/4 p-0.5 text-[12px] text-content/55"
    >
      {tabs.map(({ id, label, icon: TabIcon }) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={view === id}
          onClick={() => onSelect(id)}
          className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 font-medium transition-colors ${
            view === id ? "bg-selection text-content shadow-xs" : "hover:bg-content/5 hover:text-content"
          }`}
        >
          <TabIcon className="size-3.5 shrink-0" strokeWidth={1.75} />
          <span>{label}</span>
        </button>
      ))}
    </div>
  );
}

function useAuditorPersistence({
  folder,
  isNew,
  draft,
  setInitial,
  setDraft,
  onSaved,
  onRemoved,
}: {
  folder: string | null;
  isNew: boolean;
  draft: Draft | null;
  setInitial: (next: Draft) => void;
  setDraft: (next: Draft) => void;
  onSaved: (folder: string) => void;
  onRemoved: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setMessage(null);
    try {
      const saved = await persistAuditorDraft(draft, isNew);
      setInitial(saved);
      setDraft(saved);
      setMessage(isNew ? "Auditor created." : "Saved.");
      clearError("auditor:save");
      onSaved(saved.project);
    } catch (reason) {
      reportError("auditor:save", isNew ? "Couldn't create the auditor" : "Couldn't save the auditor", {
        say: "Your auditor settings were not saved. Try again.",
        details: reasonText(reason),
      });
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!folder || !window.confirm(`Remove the auditor from “${projectLabel(folder)}”?`)) return;
    setSaving(true);
    setMessage(null);
    try {
      await stopAuditingFolder(folder);
      clearError("auditor:remove");
      onRemoved();
    } catch (reason) {
      reportError("auditor:remove", "Couldn't stop auditing this project", {
        say: "The auditor is still on for this project. Try again.",
        details: reasonText(reason),
      });
      setSaving(false);
    }
  };

  return { saving, message, setMessage, save, remove };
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
  const { initial, setInitial, draft, setDraft, unavailable } = useAuditorDraft(folder, defaults);
  const { saving, message, setMessage, save, remove } = useAuditorPersistence({
    folder,
    isNew,
    draft,
    setInitial,
    setDraft,
    onSaved,
    onRemoved,
  });
  const [view, setView] = useState<AuditorView>("findings");
  const insi = useInsiReport(folder ?? "", view);

  if (unavailable && !draft) {
    return (
      <PanelShell title="Auditor">
        <PanelUnavailable what="the auditor" />
      </PanelShell>
    );
  }
  if (!draft || !initial) return <PanelLoading label="Loading the auditor…" />;

  const settings = draft.settings;
  const pageTabs = AUDITOR_VIEWS.filter((tab) => tab.id !== "research" || settings.insi_research === true);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const canSave = draft.project !== "" && draft.model !== "" && (isNew || dirty);
  const patch = (next: Partial<Draft>) => {
    setMessage(null);
    setDraft({ ...draft, ...next });
  };
  const patchSettings = (next: Partial<AuditSettings>) => patch({ settings: { ...settings, ...next } });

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
      removeLabel="Remove from this project"
      onRemove={isNew ? undefined : () => void remove()}
      actions={
        <AuditorFrameActions
          message={message}
          isNew={isNew}
          dirty={dirty}
          canSave={canSave}
          saving={saving}
          onCancel={onCancel}
          onReset={() => setDraft(initial)}
          onSave={() => void save()}
        />
      }
    >
      {!isNew ? <AuditorTabStrip tabs={pageTabs} view={view} onSelect={setView} /> : null}
      <AuditorReportView view={view} isNew={isNew} folder={folder} draft={draft} insi={insi} onPatch={patchSettings} />
    </EditorFrame>
  );
}
