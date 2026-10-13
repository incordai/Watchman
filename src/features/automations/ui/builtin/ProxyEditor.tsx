import { useEffect, useState } from "react";
import { Gauge, Inbox, LoaderCircle, Lock, Plus, X } from "../../../../shared/ui/icons";
import type { RecentProject } from "../../../projects/model/recents";
import type { HarnessId } from "../../../sessions/model/session";
import { Switch } from "../../../memory/ui/Switch";
import {
  DEFAULT_AUTO_MAX_SEVERITY,
  fetchForwardAll,
  fetchProxyConfig,
  forwardAllOn,
  PRD_MAX_CHARS,
  PROXY_MODES,
  proxyOnFor,
  proxyPerProject,
  sameProject,
  saveProxyConfig,
  setForwardAll,
  type ProxyBrief,
  type ProxyConfig,
  type RoadmapItem,
} from "../../../memory/model/proxy";
import {
  engineAgent,
  engineModel,
  findBuiltinSetup,
  forgetBuiltinSetup,
  recordBuiltinSetup,
  updateBuiltinKind,
} from "../../model/builtinSetups";
import { PROXY_GUIDELINES } from "../../model/engineGuidelines";
import { ToggleSwitch } from "../ToggleSwitch";
import {
  ACTION_FILLED,
  ACTION_OUTLINE,
  EditorFrame,
  GuidelineBlock,
  PanelLoading,
  PanelShell,
  PanelUnavailable,
  PickerBar,
  Pill,
  reportUnavailable,
  Row,
  SaveNote,
  SectionTitle,
  SharedNote,
  TriggerLine,
} from "./panelParts";
import { ProjectDocs } from "./ProjectDocs";
import { ProxyChat } from "./ConsoleChat";
import { clearError, reasonText, reportError } from "../../../notifications/model/errorNotices";

export const projectLabel = (project: string) =>
  project.replace(/\\/g, "/").split("/").filter(Boolean).pop() || project;

/** Where a new built-in starts: the project and model a new automation would. */
export interface BuiltinDefaults {
  project: string;
  harness: HarnessId;
  model: string;
}

interface Draft {
  project: string;
  about: string;
  goals: string;
  synopsis: string;
  prd: string;
  prdAt: number;
  roadmap: RoadmapItem[];
  handoff: boolean;
  watchAgent: boolean;
  approveEverything: boolean;
  /** The proxy is switched off for this project alone (`ProxyBrief.paused`). */
  paused: boolean;
  /** Whether the engine can switch the proxy for one project (`proxyPerProject`). */
  perProject: boolean;
  harness: HarnessId;
  model: string;
  modelSettings: Record<string, string>;
  // Kept once by the engine for every project the proxy watches: off is off
  // everywhere, and otherwise it says how far the proxy may go.
  mode: string;
  autoMaxSeverity: number;
  rules: string[];
}

const SEVERITY_OPTIONS = [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) }));

const PROMPT_FIELD =
  "block w-full resize-y bg-transparent px-3 pt-1 pb-2 text-[13px] leading-relaxed text-content outline-none select-text placeholder:text-content/35";

/** A new proxy, filled from the automation defaults: nothing is read from the engine. */
function newDraft(defaults: BuiltinDefaults): Draft {
  return {
    project: defaults.project,
    about: "",
    goals: "",
    synopsis: "",
    prd: "",
    prdAt: 0,
    roadmap: [],
    handoff: false,
    watchAgent: false,
    approveEverything: false,
    paused: false,
    perProject: false,
    harness: defaults.harness,
    model: defaults.model,
    modelSettings: {},
    mode: "recommend",
    autoMaxSeverity: DEFAULT_AUTO_MAX_SEVERITY,
    rules: [],
  };
}

export function proxyTriggerLabel(mode: string, autoMaxSeverity: number): string {
  if (mode === "decide") return `Decides up to severity ${autoMaxSeverity}`;
  if (mode === "recommend") return "Recommends on decisions";
  return "Off";
}

/**
 * The proxy set up for one project, in the automation editor's layout. A new
 * one (`project` null) is edited entirely in Watchman and reaches the engine
 * only when Create is pressed; an existing one is read from the engine it was
 * created in.
 */
export function ProxyEditor({
  project,
  defaults,
  cwd,
  recents,
  onSaved,
  onRemoved,
  onCancel,
}: {
  project: string | null;
  defaults: BuiltinDefaults;
  cwd: string;
  recents: RecentProject[];
  onSaved: (project: string) => void;
  onRemoved: () => void;
  onCancel: () => void;
}) {
  const isNew = project === null;
  const [initial, setInitial] = useState<Draft | null>(() => (isNew ? newDraft(defaults) : null));
  const [draft, setDraft] = useState<Draft | null>(initial);
  const [unavailable, setUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // The mode the switch turns back on; the engine keeps only the current one.
  const [lastActiveMode, setLastActiveMode] = useState("recommend");

  useEffect(() => {
    if (project === null) return;
    let alive = true;
    Promise.all([fetchProxyConfig(), fetchForwardAll().catch(() => [])])
      .then(([config, fwd]) => {
        if (!alive) return;
        const brief = config.briefs.find((b) => b.project === project) ?? null;
        const local = findBuiltinSetup("proxy", project);
        const start: Draft = {
          ...newDraft(defaults),
          project,
          about: brief?.about ?? "",
          goals: brief?.goals ?? "",
          synopsis: brief?.synopsis ?? "",
          prd: brief?.prd ?? "",
          prdAt: brief?.prdAt ?? 0,
          roadmap: brief?.roadmap ?? [],
          handoff: brief?.handoff ?? false,
          watchAgent: brief?.watchAgent ?? false,
          approveEverything: forwardAllOn(fwd, project),
          paused: brief?.paused === true,
          perProject: proxyPerProject(config),
          ...(local
            ? { harness: local.harness, model: local.model, modelSettings: local.modelSettings }
            : {}),
          mode: config.mode,
          autoMaxSeverity: config.autoMaxSeverity,
          rules: config.rules,
        };
        if (start.mode !== "off") setLastActiveMode(start.mode);
        setInitial(start);
        setDraft(start);
        clearError("proxy:load");
      })
      .catch((reason: unknown) => {
        if (!alive) return;
        setUnavailable(true);
        reportUnavailable("proxy:load", "the proxy", reason);
      });
    return () => {
      alive = false;
    };
    // `defaults` only seeds fields the engine does not keep; a new project reloads.
  }, [project]);

  if (unavailable && !draft) {
    return (
      <PanelShell title="Proxy">
        <PanelUnavailable what="the proxy" />
      </PanelShell>
    );
  }
  if (!draft || !initial) return <PanelLoading label="Loading the proxy…" />;

  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const patch = (next: Partial<Draft>) => {
    setMessage(null);
    setDraft({ ...draft, ...next });
  };
  const prdTooLong = draft.prd.length > PRD_MAX_CHARS;
  const canSave = draft.project !== "" && draft.model !== "" && !prdTooLong && (isNew || dirty);
  // This project's proxy: the shared mode on, and this project not switched off.
  const on = draft.mode !== "off" && !(draft.perProject && draft.paused);

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      // The engine's current copy: other projects' briefs and anything saved
      // elsewhere since are kept, never overwritten from this screen.
      const fresh: ProxyConfig = await fetchProxyConfig();
      if (isNew && fresh.briefs.some((b) => sameProject(b.project, draft.project))) {
        throw new Error("The proxy already watches this project.");
      }
      const existing = fresh.briefs.find((b) => b.project === draft.project);
      // An engine with no brief yet cannot say; one that keeps a sent switch
      // will, and one without it drops the field, which changes nothing.
      const perProject = fresh.briefs.length === 0 || proxyPerProject(fresh);
      const brief: ProxyBrief = {
        // The engine's own bookkeeping on this brief travels back untouched.
        extra: existing?.extra ?? {},
        project: draft.project,
        about: draft.about.trim(),
        goals: draft.goals.trim(),
        synopsis: draft.synopsis.trim(),
        prd: draft.prd,
        prdAt:
          draft.prd !== initial.prd
            ? draft.prd
              ? Math.floor(Date.now() / 1000)
              : 0
            : (existing?.prdAt ?? draft.prdAt),
        roadmap: draft.roadmap
          .map((item) => ({ ...item, title: item.title.trim() }))
          .filter((item) => item.title !== ""),
        handoff: draft.handoff,
        watchAgent: draft.watchAgent,
        paused: perProject ? draft.paused : null,
      };
      const changed = <K extends keyof Draft>(key: K) =>
        isNew || JSON.stringify(draft[key]) !== JSON.stringify(initial[key]);
      const mode = changed("mode") ? draft.mode : fresh.mode;
      // Turning the shared mode on from this project wakes THIS project only:
      // every other one stays off, as it was a moment ago.
      const wakeOnlyThis = perProject && fresh.mode === "off" && mode !== "off";
      const briefs = [
        ...fresh.briefs
          .filter((b) => b.project !== draft.project)
          .map((b) => (wakeOnlyThis ? { ...b, paused: true } : b)),
        brief,
      ];
      const rules = draft.rules.map((r) => r.trim()).filter(Boolean);
      const modelChanged = changed("harness") || changed("model") || changed("modelSettings");
      const next: ProxyConfig = {
        ...fresh,
        // The brief keeps its place in the engine's list.
        briefs: existing ? fresh.briefs.map((b) => briefs.find((n) => n.project === b.project) ?? b) : briefs,
        mode,
        autoMaxSeverity: changed("autoMaxSeverity") ? draft.autoMaxSeverity : fresh.autoMaxSeverity,
        // A new setup adds its rules to the ones already standing.
        rules: isNew
          ? [...fresh.rules, ...rules.filter((r) => !fresh.rules.includes(r))]
          : changed("rules")
            ? rules
            : fresh.rules,
        ...(modelChanged
          ? {
              source: "cli",
              agent: engineAgent(draft.harness),
              model: engineModel(draft.model),
              effort: draft.modelSettings.effort ?? "",
            }
          : {}),
      };
      await saveProxyConfig(fresh, next);
      if (draft.approveEverything !== initial.approveEverything) {
        await setForwardAll(draft.approveEverything, draft.project);
      }
      recordBuiltinSetup({
        kind: "proxy",
        project: draft.project,
        harness: draft.harness,
        model: draft.model,
        modelSettings: draft.modelSettings,
        enabled: proxyOnFor(next, draft.project),
        trigger: proxyTriggerLabel(next.mode, next.autoMaxSeverity),
      });
      // The mode is one setting for every project, so every proxy card shows
      // it; whether each is on is its own, unless this engine cannot say.
      updateBuiltinKind("proxy", {
        ...(perProject ? {} : { enabled: next.mode !== "off" }),
        trigger: proxyTriggerLabel(next.mode, next.autoMaxSeverity),
      });
      const saved = {
        ...draft,
        rules: next.rules,
        mode: next.mode,
        autoMaxSeverity: next.autoMaxSeverity,
        perProject: proxyPerProject(next),
      };
      setInitial(saved);
      setDraft(saved);
      setMessage(isNew ? "Proxy created." : "Saved.");
      clearError("proxy:save");
      onSaved(draft.project);
    } catch (reason) {
      reportError("proxy:save", isNew ? "Couldn't create the proxy" : "Couldn't save the proxy", reasonText(reason));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!project) return;
    if (!window.confirm(`Stop the proxy watching “${projectLabel(project)}”?`)) return;
    setSaving(true);
    setMessage(null);
    try {
      const fresh = await fetchProxyConfig();
      await saveProxyConfig(fresh, {
        ...fresh,
        briefs: fresh.briefs.filter((b) => b.project !== project),
      });
      if (initial.approveEverything) await setForwardAll(false, project);
      forgetBuiltinSetup("proxy", project);
      clearError("proxy:remove");
      onRemoved();
    } catch (reason) {
      reportError("proxy:remove", "Couldn't remove the proxy from this project", reasonText(reason));
      setSaving(false);
    }
  };

  const modeHint = PROXY_MODES.find((m) => m.value === draft.mode)?.hint;

  return (
    <EditorFrame
      title="Proxy"
      enabled={on}
      enabledLabel={draft.perProject || isNew ? "the proxy for this project" : "the proxy for every project"}
      onEnabledChange={(next) => {
        if (draft.perProject || isNew) {
          // This project only; the shared mode comes on if it was off.
          patch({ paused: !next, ...(next && draft.mode === "off" ? { mode: lastActiveMode } : {}) });
          return;
        }
        // An engine that can only switch every project at once.
        if (!next && on) setLastActiveMode(draft.mode);
        patch({ mode: next ? lastActiveMode : "off" });
      }}
      project={draft.project}
      isNew={isNew}
      cwd={cwd}
      recents={recents}
      onPickProject={(path) => patch({ project: path })}
      removeLabel="Remove from this project"
      onRemove={isNew ? undefined : () => void remove()}
      chatLabel="Chat with the proxy"
      chat={
        isNew ? undefined : (
          <ProxyChat
            project={draft.project}
            harness={draft.harness}
            model={draft.model}
            modelSettings={draft.modelSettings}
            onModelChange={(harness, model) => patch({ harness, model })}
            onModelSettingsChange={(modelSettings) => patch({ modelSettings })}
          />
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
              <TriggerLine icon={<Inbox className="size-3.5" strokeWidth={1.75} />}>
                <span>When an agent asks for a decision</span>
                <Pill
                  label="Decision mode"
                  value={draft.mode}
                  options={PROXY_MODES}
                  onChange={(mode) => {
                    if (mode !== "off") setLastActiveMode(mode);
                    patch({ mode });
                  }}
                />
                <span className="text-content/35">{modeHint}</span>
              </TriggerLine>
            </li>
            <li>
              <TriggerLine icon={<Gauge className="size-3.5" strokeWidth={1.75} />}>
                <span>{draft.mode === "decide" ? "Acts up to severity" : "Would act up to severity"}</span>
                <Pill
                  label="Severity ceiling"
                  value={String(draft.autoMaxSeverity)}
                  options={SEVERITY_OPTIONS}
                  disabled={!on}
                  onChange={(value) => patch({ autoMaxSeverity: Number(value) })}
                />
                <span className="text-content/35">
                  {!on
                    ? "turn the proxy on to use it"
                    : draft.mode === "decide"
                      ? "anything more severe, and every PIN-gated item, comes to you"
                      : "not in force: in Recommend every decision still comes to you"}
                </span>
              </TriggerLine>
            </li>
            <li>
              <TriggerLine icon={<Lock className="size-3.5" strokeWidth={1.75} />}>
                <span className="min-w-0 flex-1">
                  Every tool call in this project goes to the proxy
                  <span className="text-content/35"> instead of the terminal prompt</span>
                </span>
                <ToggleSwitch
                  label="Approve everything in this project"
                  on={draft.approveEverything}
                  disabled={draft.project === ""}
                  onChange={(approveEverything) => patch({ approveEverything })}
                  compact
                />
              </TriggerLine>
            </li>
          </ul>
        </div>
        <p className="mt-2 px-1 text-[11px] text-content/35">
          The mode and severity limit are shared by every project the proxy watches.
        </p>
      </section>

      <section>
        <SectionTitle>Instructions</SectionTitle>
        <div className="mt-3 divide-y divide-content/8 rounded-md border border-content/10">
          {PROXY_GUIDELINES.map((guideline) => (
            <GuidelineBlock key={guideline.source} guideline={guideline} />
          ))}
        </div>
        <div className="relative mt-3 rounded-md border border-content/10 bg-content/3 backdrop-blur-sm has-focus:border-content/20">
          <label className="block pt-2.5">
            <span className="block px-3 text-[11px] text-content/45">About this project</span>
            <textarea
              value={draft.about}
              rows={2}
              onChange={(event) => patch({ about: event.target.value })}
              placeholder="e.g. Hindi news portal, Next.js + Postgres"
              className={PROMPT_FIELD}
            />
          </label>
          <label className="block border-t border-content/8 pt-2.5">
            <span className="block px-3 text-[11px] text-content/45">Goals: what the proxy protects</span>
            <textarea
              value={draft.goals}
              rows={2}
              onChange={(event) => patch({ goals: event.target.value })}
              placeholder="e.g. ship fast, never break prod, no new dependencies"
              className={PROMPT_FIELD}
            />
          </label>
          <div className="border-t border-content/8 px-3 pt-2.5 pb-2">
            <span className="flex items-baseline gap-2 text-[11px] text-content/45">
              <span className="mr-auto">Standing rules: added to every decision</span>
              <SharedNote />
            </span>
            {draft.rules.length > 0 ? (
              <ul className="mt-1 space-y-0.5">
                {draft.rules.map((rule, index) => (
                  <li key={index} className="group flex items-center gap-1">
                    <input
                      value={rule}
                      aria-label={`Standing rule ${index + 1}`}
                      placeholder="e.g. Approve deploys only after local tests pass"
                      onChange={(event) =>
                        patch({
                          rules: draft.rules.map((r, i) => (i === index ? event.target.value : r)),
                        })
                      }
                      className="h-7 min-w-0 flex-1 bg-transparent text-[13px] text-content outline-none select-text placeholder:text-content/35"
                    />
                    <button
                      type="button"
                      aria-label={`Remove standing rule ${index + 1}`}
                      onClick={() => patch({ rules: draft.rules.filter((_, i) => i !== index) })}
                      className="grid size-6 shrink-0 place-items-center rounded-md text-content/35 opacity-0 transition-opacity duration-150 ease-out group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-content/8 hover:text-content focus-visible:opacity-100"
                    >
                      <X className="size-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <button
              type="button"
              onClick={() => patch({ rules: [...draft.rules, ""] })}
              className="mt-1 flex h-7 items-center gap-1.5 text-[12px] text-content/50 hover:text-content"
            >
              <Plus className="size-3.5" />
              Add rule
            </button>
          </div>
        </div>
        <p className="mt-2 px-1 text-[11px] text-content/35">
          The engine adds the standing rules and this project's brief after its guideline.
        </p>
      </section>

      <section>
        <SectionTitle aside={<SharedNote />}>Model</SectionTitle>
        <div className="mt-3 rounded-md border border-content/10 pt-2">
          <PickerBar
            harness={draft.harness}
            model={draft.model}
            modelSettings={draft.modelSettings}
            project={draft.project}
            onChange={(harness, model) => patch({ harness, model })}
            onSettingsChange={(modelSettings) => patch({ modelSettings })}
          />
        </div>
      </section>

      <ProjectDocs
        value={{
          synopsis: draft.synopsis,
          prd: draft.prd,
          prdAt: draft.prdAt,
          roadmap: draft.roadmap,
        }}
        onChange={patch}
      />

      <section>
        <SectionTitle>Session</SectionTitle>
        <div className="mt-3 divide-y divide-content/7 rounded-md border border-content/10">
          <Row
            label="Write a handoff"
            hint={
              draft.handoff
                ? "A session here that ends without compacting is summarised for the next one."
                : "Sessions that never compact hand over nothing; the next one starts cold."
            }
          >
            <Switch label="Write a handoff" on={draft.handoff} onChange={(handoff) => patch({ handoff })} />
          </Row>
          <Row
            label="Watch the agent"
            hint={
              draft.watchAgent
                ? "After 5 quiet minutes the proxy leaves the agent a note, fenced as data."
                : "The proxy tells you when the agent stalls and says nothing to the agent."
            }
          >
            <Switch
              label="Watch the agent"
              tone="warn"
              on={draft.watchAgent}
              onChange={(watchAgent) => patch({ watchAgent })}
            />
          </Row>
        </div>
      </section>
    </EditorFrame>
  );
}
