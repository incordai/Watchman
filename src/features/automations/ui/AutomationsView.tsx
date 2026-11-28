// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import { Gauge, LoaderCircle, Lock, Plus, Search, Zap } from "../../../shared/ui/icons";
import { ProjectLogoIcon } from "../../projects/ui/ProjectLogoIcon";
import { ProjectMascot } from "../../projects/ui/ProjectMascot";
import { OverlayNav } from "../../../app/shell/TitleBar";
import { WindowControls } from "../../../app/shell/WindowControls";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { useTabGroupLogos } from "../../projects/hooks/useTabGroupLogos";
import {
  defaultSessionChoice,
  engineModelName,
  firstEnabledHarness,
  getModelSnapshot,
  modelsFor,
  preferredModelId,
  subscribeModels,
} from "../../sessions/model/models";
import { subscribeActiveCli } from "../../providers/model/activeCli";
import { apiSourcesSnapshot, subscribeApiSources } from "../../settings/model/apiSources";
import { projectKey, projectName } from "../../../shared/lib/paths";
import { IS_MAC } from "../../../platform/tauri/platform";
import { looksLikeProject, type RecentProject } from "../../projects/model/recents";
import {
  loadTabGroupColors,
  loadTabGroupCustomColors,
  loadTabGroupLabels,
  loadTabGroupMascots,
  resolveTabGroupColor,
  resolveTabGroupLabel,
  resolveTabGroupLogo,
  resolveTabGroupMascot,
} from "../../workspace/model/tabGroups";
import { BackgroundJobsPanel, JOBS_TRIGGER } from "./builtin/BackgroundJobsPanel";
import { ProxyEditor, projectLabel } from "./builtin/ProxyEditor";
import {
  BUILTIN_AUTOMATIONS,
  builtinById,
  type BuiltinIcon,
  type BuiltinId,
  type BuiltinSelection,
} from "./builtin/builtins";
import {
  decisionFor,
  fetchProxyConfig,
  proxyOnFor,
  saveProxyConfig,
  withProjectProxy,
} from "../../memory/model/proxy";
import {
  fetchAudit,
  fetchJobs,
  jobsModel,
  jobsOn,
  saveAudit,
  saveJobs,
  withFolderAudit,
} from "../../memory/model/backgroundAgents";
import { AuditorEditor, auditTriggerLabel } from "./builtin/AuditorEditor";
import { proxyTriggerLabel, type BuiltinDefaults } from "./builtin/ProxyEditor";
import {
  ENGINE_HARNESSES,
  engineAuditor,
  findBuiltinSetup,
  loadBuiltinSetups,
  mergeEngineSetups,
  recordBuiltinSetup,
  setupKey,
  subscribeBuiltinSetups,
  updateBuiltinKind,
  type BuiltinSetup,
  type EngineBuiltins,
} from "../model/builtinSetups";
import { proxyProjects } from "../../chat/model/chatTarget";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { ToggleSwitch } from "./ToggleSwitch";
import type { HarnessId } from "../../sessions/model/session";
import { usePhoneSplit } from "../../../app/mobile/phoneSplit";

/*
 * THE AUTOMATIONS PAGE: the Incord engine's three built-in agents, Background jobs, Proxy and Auditor, each
 * with its switch and its settings. The user-made, prompt-based automations (a prompt run on a schedule or
 * by an inbox event, with templates, run history and Run now) were removed 2026-11-20 (the owner): this page
 * keeps only the engine's own agents. Wired in `App.tsx`.
 */

type Props = {
  besideRail?: boolean;
  compactRail?: boolean;
  cwd?: string;
  recents: RecentProject[];
  onClose: () => void;
  onToggleSidebar?: () => void;
};

let rememberedBuiltin: BuiltinSelection | null = null;

/** A built-in in the list. */
interface BuiltinRow {
  key: string;
  selection: BuiltinSelection;
  id: BuiltinId;
  title: string;
  /** The project's folder or name; empty for an install-wide agent. */
  project: string;
  trigger: string;
  enabled: boolean;
  /** Names what the switch turns on and off. */
  scope: string;
  model: string;
  harness: HarnessId;
}

/** What a card's switch turns on and off: the proxy or auditor for its own project, or the install-wide title job. */
const builtinScope = (kind: BuiltinId, project: string) =>
  kind === "jobs" ? "the background title job" : `the ${kind} for ${projectLabel(project)}`;

/** Said when an engine can only switch the proxy or the auditor for every project at once. */
const PER_PROJECT_UNSUPPORTED = (what: string) =>
  `This memory engine can only switch the ${what} on or off for every project at once, so nothing was changed. ` +
  "Switching one project comes with the next engine update.";

/** The list's rows for the built-ins created from Watchman, read locally. */
function builtinRows(setups: readonly BuiltinSetup[]): BuiltinRow[] {
  return setups.map((setup) => {
    return {
      key: setupKey(setup),
      selection:
        setup.kind === "proxy"
          ? { kind: "proxy", project: setup.project }
          : setup.kind === "auditor"
            ? { kind: "auditor", folder: setup.project }
            : { kind: "jobs" },
      id: setup.kind,
      title: builtinById(setup.kind).name,
      project: setup.project,
      trigger: setup.trigger,
      enabled: setup.enabled,
      scope: builtinScope(setup.kind, setup.project),
      // The model it runs, by name, never the catalog's default in its place (`models.ts` engineModelName).
      model: engineModelName(setup.harness, setup.model),
      harness: setup.harness,
    };
  });
}

const selectionKey = (s: BuiltinSelection) =>
  s.kind === "proxy" ? `proxy:${s.project}` : s.kind === "auditor" ? `auditor:${s.folder}` : "jobs";

const sameSelection = (a: BuiltinSelection | null, b: BuiltinSelection) =>
  a !== null && selectionKey(a) === selectionKey(b);

const BUILTIN_ICONS: Record<BuiltinIcon, typeof Search> = {
  search: Search,
  lock: Lock,
  gauge: Gauge,
};

export function AutomationsView({
  besideRail = false,
  compactRail = false,
  cwd,
  recents,
  onClose,
  onToggleSidebar,
}: Props) {
  return (
    <div
      role="region"
      aria-label="Automations"
      data-app-automations
      className="flex min-h-0 min-w-0 flex-1 flex-col text-content"
    >
      <div
        className="flex h-10 shrink-0 select-none items-center border-b border-stroke"
        data-tauri-drag-region="deep"
      >
        {IS_MAC && compactRail ? <div className="w-4 shrink-0" /> : null}
        {IS_MAC && !besideRail ? <div className="w-[78px] shrink-0" /> : null}
        {besideRail ? null : (
          <OverlayNav onBack={onClose} onToggleSidebar={onToggleSidebar} />
        )}
        <div className="flex min-w-0 flex-1 items-center gap-2 px-3 text-[13px]">
          <Zap
            className="size-3.5 shrink-0 text-content/45"
            strokeWidth={1.75}
          />
          <span className="min-w-0 truncate text-content">Automations</span>
        </div>
        {IS_MAC ? null : <WindowControls />}
      </div>
      <AutomationsContent cwd={cwd} recents={recents} />
    </div>
  );
}

function AutomationsContent({ cwd, recents }: Pick<Props, "cwd" | "recents">) {
  // A phone shows the built-in; the list slides in over it
  // (`app/mobile/phoneSplit.tsx`), out on arrival when none is open.
  const split = usePhoneSplit(rememberedBuiltin === null);
  const [query, setQuery] = useState("");
  const [loaded, setLoaded] = useState(false);
  // Failures are said in notification cards, not on this page.
  const fail = (key: string, title: string, reason: unknown) => reportError(key, title, { say: "That did not go through. Try again in a moment.", details: reasonText(reason) });
  const [builtin, setBuiltinState] = useState<BuiltinSelection | null>(rememberedBuiltin);
  const setBuiltin = (next: BuiltinSelection | null) => {
    rememberedBuiltin = next;
    setBuiltinState(next);
  };
  // The built-ins come from the engine: every project it has a proxy brief
  // or an auditor folder for, whether set up here, from the dashboard or on
  // another device, and its install-wide title job. This machine's records
  // add the model it chose, and stand in for a kind the engine could not be
  // asked about. Creating one still asks the engine nothing until Create.
  const [setups, setSetups] = useState(loadBuiltinSetups);
  const [engineBuiltins, setEngineBuiltins] = useState<EngineBuiltins>({ proxy: null, auditor: null, jobs: null });
  const loadEngineBuiltins = useCallback(() => {
    const proxy = fetchProxyConfig().then(
      (config) => {
        clearError("automations:proxy-list");
        setEngineBuiltins((e) => ({
          ...e,
          // Each project's own mode and model: none is shared with another.
          proxy: {
            projects: proxyProjects(config).map((project) => {
              const decision = decisionFor(config, project);
              // What the proxy runs on, as the engine decides it (the CLI picked last first), like the auditor's row;
              // the stored decision only from an older engine that does not say (`proxy.ts` ProxyConfig.resolved).
              const runs = config.resolved[project];
              return {
                project,
                on: proxyOnFor(config, project),
                trigger: proxyTriggerLabel(decision.mode, decision.autoMaxSeverity),
                agent: runs?.agent ?? decision.agent,
                model: runs?.model ?? decision.model,
                resolved: runs !== undefined,
                // What its web research and fact-checks run on, where the engine says (`proxy.ts` ProxyRunsOn.research).
                ...(runs && "research" in runs ? { research: runs.research } : {}),
              };
            }),
          },
        }));
      },
      (reason: unknown) => fail("automations:proxy-list", "Couldn't read the proxy's projects", reason),
    );
    const audit = fetchAudit().then(
      (state) => {
        clearError("automations:auditor-list");
        // Every folder the engine audits, the projects it added switched off, and the agent and model it
        // resolved it runs on (`engineAuditor`).
        setEngineBuiltins((e) => ({ ...e, auditor: engineAuditor(state, auditTriggerLabel(state.settings.cadence)) }));
      },
      (reason: unknown) => fail("automations:auditor-list", "Couldn't read the auditor's projects", reason),
    );
    const jobs = fetchJobs().then(
      ({ settings, runsOn }) => {
        clearError("automations:jobs-list");
        setEngineBuiltins((e) => ({
          ...e,
          jobs: { on: jobsOn(settings), trigger: JOBS_TRIGGER, agent: settings.agent, model: jobsModel(settings), runsOn },
        }));
      },
      (reason: unknown) => fail("automations:jobs-list", "Couldn't read the background title job", reason),
    );
    void Promise.all([proxy, audit, jobs]).then(() => setLoaded(true));
  }, []);
  useEffect(() => {
    loadEngineBuiltins();
    const onModelsChanged = () => loadEngineBuiltins();
    window.addEventListener("watchman:agent-models-changed", onModelsChanged);
    const stopActiveCli = subscribeActiveCli(() => loadEngineBuiltins());
    const stopSetups = subscribeBuiltinSetups(() => {
      setSetups(loadBuiltinSetups());
      // A create, save or remove here changes what the engine holds.
      loadEngineBuiltins();
    });
    return () => {
      window.removeEventListener("watchman:agent-models-changed", onModelsChanged);
      stopActiveCli();
      stopSetups();
    };
  }, [loadEngineBuiltins]);
  const [builtinEpoch, setBuiltinEpoch] = useState(0);
  // The switch on a built-in's card. The proxy and the auditor switch for the
  // card's own project only (`withProjectProxy`, `withFolderAudit`); the title
  // job is install-wide. An engine that can only switch every project at once
  // is told so and left as it was, never switched for all of them.
  const toggleBuiltin = async (row: BuiltinRow, enabled: boolean) => {
    const remember = (trigger?: string) => {
      const record = findBuiltinSetup(row.id, row.project);
      if (record) recordBuiltinSetup({ ...record, enabled, ...(trigger ? { trigger } : {}) });
    };
    try {
      if (row.id === "proxy") {
        const fresh = await fetchProxyConfig();
        const next = withProjectProxy(fresh, row.project, enabled);
        if (!next) throw new Error(PER_PROJECT_UNSUPPORTED("proxy"));
        await saveProxyConfig(fresh, next);
        const decision = decisionFor(next, row.project);
        remember(proxyTriggerLabel(decision.mode, decision.autoMaxSeverity));
      } else if (row.id === "auditor") {
        const fresh = (await fetchAudit()).settings;
        const next = withFolderAudit(fresh, row.project, enabled);
        if (!next) throw new Error(PER_PROJECT_UNSUPPORTED("auditor"));
        await saveAudit(next);
        remember();
      } else {
        const fresh = (await fetchJobs()).settings;
        // Turning on keeps a job that runs on the Incord service there.
        const on = jobsOn(fresh) ? fresh.mode : "local";
        await saveJobs({ ...fresh, mode: enabled ? on : "off" });
        updateBuiltinKind("jobs", { enabled });
      }
      clearError("automations:builtin-switch");
    } catch (reason: unknown) {
      fail("automations:builtin-switch", `Couldn't switch ${enabled ? "on" : "off"} ${row.scope}`, reason);
    } finally {
      // An open editor of the same kind reloads, so it shows the new state.
      if (rememberedBuiltin?.kind === row.id) setBuiltinEpoch((n) => n + 1);
      loadEngineBuiltins();
    }
  };
  const logos = useTabGroupLogos();
  const [groupLabels] = useState(loadTabGroupLabels);
  const [groupMascots] = useState(loadTabGroupMascots);
  const [groupColors] = useState(loadTabGroupColors);
  const [groupCustomColors] = useState(loadTabGroupCustomColors);

  const modelSnap = useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  const apiSources = useSyncExternalStore(subscribeApiSources, apiSourcesSnapshot, apiSourcesSnapshot);

  const visibleBuiltins = useMemo(() => {
    const rows = builtinRows(mergeEngineSetups(setups, engineBuiltins));
    const needle = query.trim().toLocaleLowerCase();
    return needle
      ? rows.filter((row) =>
          `${row.title}\n${row.trigger}\n${row.project}\n${projectLabel(row.project)}`
            .toLocaleLowerCase()
            .includes(needle),
        )
      : rows;
  }, [query, setups, engineBuiltins, modelSnap, apiSources]);

  // A new built-in starts in the open project, on a CLI the engine runs.
  const builtinDefaults = (): BuiltinDefaults => {
    const project = cwd && looksLikeProject(cwd) ? cwd : (recents[0]?.path ?? "~");
    const preferred = defaultSessionChoice(project);
    const target = firstEnabledHarness(project, preferred.harness);
    if (ENGINE_HARNESSES.includes(target)) {
      const model =
        (preferred.harness === target ? preferred.model : undefined) ??
        modelsFor(target)[0]?.id ??
        preferredModelId(target);
      return { project, harness: target, model };
    }
    const harness = ENGINE_HARNESSES[0]!;
    return {
      project,
      harness,
      model: modelsFor(harness)[0]?.id ?? preferredModelId(harness),
    };
  };

  const beginCreate = () => {
    setBuiltin(null);
    split.showDetail();
  };

  const listLock = useLockOverscroll<HTMLDivElement>();

  return (
    <div className="flex min-h-0 min-w-0 flex-1 text-content">
      {split.scrim}
      <aside className={`flex w-[280px] shrink-0 flex-col border-r border-stroke ${split.listClass}`}>
        <div className="flex h-9 shrink-0 items-center gap-1 border-b border-stroke px-2">
          <label className="relative flex h-7 min-w-0 flex-1 items-center">
            <Search className="pointer-events-none absolute left-2 size-3 shrink-0 text-content/40" />
            <span className="sr-only">Filter automations</span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter automations"
              spellCheck={false}
              autoComplete="off"
              className="h-7 w-full rounded-md bg-transparent pl-7 pr-2 text-[12px] outline-none placeholder:text-content/40"
            />
          </label>
          <button
            type="button"
            title="Set up a built-in"
            aria-label="Set up a built-in"
            onClick={beginCreate}
            className="grid size-6 shrink-0 place-items-center rounded-md text-content/45 hover:bg-content/10 hover:text-content"
          >
            <Plus className="size-3.5" strokeWidth={1.75} />
          </button>
        </div>
        <div
          ref={listLock}
          className="min-h-0 flex-1 overflow-y-auto overscroll-none p-1.5"
        >
          {!loaded && visibleBuiltins.length === 0 ? (
            <div className="grid place-items-center py-12 text-content/35">
              <LoaderCircle className="size-4 animate-spin" />
            </div>
          ) : visibleBuiltins.length > 0 ? (
            <ul className="space-y-0.5">
              {visibleBuiltins.map((row) => (
                <li key={row.key}>
                  <BuiltinCard
                    row={row}
                    active={sameSelection(builtin, row.selection)}
                    logos={logos}
                    labels={groupLabels}
                    mascots={groupMascots}
                    colors={groupColors}
                    customColors={groupCustomColors}
                    onSelect={() => {
                      setBuiltin(row.selection);
                      split.showDetail();
                    }}
                    onToggle={(enabled) => void toggleBuiltin(row, enabled)}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-3 py-8 text-center text-[12px] text-content/45">
              {query.trim() ? "No matching automations" : "Nothing is set up yet"}
            </p>
          )}
        </div>
      </aside>

      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {builtin ? (
          builtin.kind === "proxy" ? (
            <ProxyEditor
              key={`${builtin.project ?? "new"}:${builtinEpoch}`}
              project={builtin.project}
              defaults={builtinDefaults()}
              cwd={cwd ?? ""}
              recents={recents}
              onSaved={(project) => setBuiltin({ kind: "proxy", project })}
              onRemoved={() => {
                setBuiltin(null);
              }}
              onCancel={() => {
                setBuiltin(null);
              }}
            />
          ) : builtin.kind === "auditor" ? (
            <AuditorEditor
              key={`${builtin.folder ?? "new"}:${builtinEpoch}`}
              folder={builtin.folder}
              defaults={builtinDefaults()}
              cwd={cwd ?? ""}
              recents={recents}
              onSaved={(folder) => setBuiltin({ kind: "auditor", folder })}
              onRemoved={() => {
                setBuiltin(null);
              }}
              onCancel={() => {
                setBuiltin(null);
              }}
            />
          ) : (
            <BackgroundJobsPanel
              key={builtinEpoch}
              isNew={engineBuiltins.jobs === null && !setups.some((s) => s.kind === "jobs")}
              defaults={builtinDefaults()}
              onCancel={() => {
                setBuiltin(null);
              }}
            />
          )
        ) : (
          <BuiltinPicker
            onPickBuiltin={(id) => {
              // The proxy and the auditor are set up per project, so picking one
              // starts a new setup; background jobs is the one install-wide config.
              setBuiltin(
                id === "proxy"
                  ? { kind: "proxy", project: null }
                  : id === "auditor"
                    ? { kind: "auditor", folder: null }
                    : { kind: "jobs" },
              );
            }}
          />
        )}
      </main>
    </div>
  );
}

/** A built-in set up for a project, as a card. */
function BuiltinCard({
  row,
  active,
  logos,
  labels,
  mascots,
  colors,
  customColors,
  onSelect,
  onToggle,
}: {
  row: BuiltinRow;
  active: boolean;
  logos: Record<string, string>;
  labels: Record<string, string>;
  mascots: Record<string, string>;
  colors: Record<string, number>;
  customColors: Record<string, string>;
  onSelect: () => void;
  onToggle: (enabled: boolean) => void;
}) {
  const Icon = BUILTIN_ICONS[builtinById(row.id).icon];
  const seed = row.project ? projectName(row.project) : "";
  const key = row.project ? projectKey(row.project) : "";
  const project = row.project ? resolveTabGroupLabel(key, labels, seed) : "All projects";
  const logoPath = row.project ? resolveTabGroupLogo(key, logos) : undefined;
  return (
    <div
      className={`group rounded-md border px-2.5 py-2 ${
        active
          ? "border-transparent bg-selection"
          : "border-transparent hover:bg-content/5"
      }`}
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-current={active ? "true" : undefined}
          onClick={onSelect}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[10px] text-content/45"
        >
          <Icon className="size-3 shrink-0" strokeWidth={1.75} />
          <span className="min-w-0 truncate">{row.trigger}</span>
        </button>
        <ToggleSwitch
          label={`${row.enabled ? "Turn off" : "Turn on"} ${row.scope}`}
          on={row.enabled}
          onChange={onToggle}
          compact
        />
      </div>
      <button type="button" onClick={onSelect} className="mt-1 w-full text-left">
        <span className="block truncate text-[13px] font-semibold text-content">
          {row.title}
        </span>
        <span className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] text-content/45">
          {logoPath ? (
            <ProjectLogoIcon
              path={logoPath}
              className="size-3.5 shrink-0 rounded-sm"
              imageClassName="size-3.5"
            />
          ) : row.project ? (
            <ProjectMascot
              project={seed}
              color={resolveTabGroupColor(key, colors, customColors, seed)}
              name={resolveTabGroupMascot(key, mascots)}
              className="size-3 shrink-0"
            />
          ) : null}
          <span className="min-w-0 truncate" title={row.project || undefined}>
            {project}
          </span>
          <span
            title={row.model}
            className="ml-auto flex min-w-0 max-w-28 items-center gap-1 text-content/50"
          >
            <HarnessIcon harness={row.harness} className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">{row.model}</span>
          </span>
        </span>
      </button>
    </div>
  );
}

/** What the page shows when no built-in is open: the engine's three agents, to set one up. */
function BuiltinPicker({ onPickBuiltin }: { onPickBuiltin: (id: BuiltinId) => void }) {
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  return (
    <div
      ref={lockOverscroll}
      className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-none"
    >
      <div className="mx-auto w-full max-w-5xl px-8 pt-5 pb-10">
        <h1 className="text-[20px] font-semibold leading-tight text-content">
          Set up a built-in
        </h1>
        <p className="mt-1.5 text-[13px] text-content/50">
          The engine's own agents. Pick one to set it up.
        </p>
        <div className="mt-4 grid grid-cols-1 gap-3 min-[780px]:grid-cols-2">
          {BUILTIN_AUTOMATIONS.map((entry) => {
            const Icon = BUILTIN_ICONS[entry.icon];
            return (
              <button
                key={entry.id}
                type="button"
                onClick={() => onPickBuiltin(entry.id)}
                className="flex min-h-37 flex-col rounded-xl border border-content/10 p-4 text-left hover:border-content/16 hover:bg-content/5"
              >
                <div className="flex gap-3">
                  <span className="grid size-9 shrink-0 place-items-center rounded-full bg-accent/15 text-accent">
                    <Icon className="size-4" strokeWidth={1.75} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium text-content">
                      {entry.name}
                    </span>
                    <span className="mt-1 block text-[12px] leading-snug text-content/50">
                      {entry.description}
                    </span>
                  </span>
                </div>
                <span className="mt-auto pt-3 text-[11px] text-content/45">
                  {entry.id === "jobs"
                    ? "One setup for every project"
                    : "Set up per project"}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
