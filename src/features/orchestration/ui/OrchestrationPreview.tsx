// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { HARNESS_TITLE, type Block, type HarnessId } from "../../sessions/model/session";
import {
  formatEstimate,
  formatUsd,
  MAX_WORKERS,
  planCost,
  planEstimate,
  taskCost,
  taskModelLine,
  type OrchestrationChoice,
  type ProposedTask,
} from "../model/orchestrationPlan";
import { orchestrator } from "../model/orchestrator";
import { resizeComposer } from "../../sessions/model/composerResize";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import {
  findModel,
  mergeModelSettings,
  modelEffortLabel,
  modelEffortSetting,
} from "../../sessions/model/models";
import { LAYER } from "../../../shared/lib/layers";
import { OrchestrationActions, OrchestrationWorkers } from "./OrchestrationActions";
import { ensureOnce, repositoryBlocker } from "../../projects/model/projectRepository";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import { ModelFlyoutAccountBar } from "../../sessions/ui/ModelFlyoutAccountBar";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  providerAccountExists,
  providerAccountLabel,
  providerAccounts,
  selectedProviderAccountId,
  subscribeProviderAccounts,
  supportsProviderAccounts,
} from "../../providers/model/providerAccounts";
import { subscribeRateLimits } from "../../providers/model/rateLimitsCache";
import {
  explicitSlotProviderAccountId,
  orchRoleAccountSlotKey,
  slotProviderAccountsRevision,
  subscribeSlotProviderAccounts,
} from "../../providers/model/slotAccounts";
import { bestAccountIdForHarness } from "../../../app/hooks/useCliFallback";
import { Popover } from "../../../shared/ui/Popover";
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  CircleHelp,
  MessageMultiple,
  Play,
  Search,
} from "../../../shared/ui/icons";

/**
 * Where a task's model comes from, by short names: the agent, and for a model listed under a heading of its own (Incode's
 * CLIs and API services: "Incode · Z.ai") that heading too, so two services' models are told apart (the owner, 2026-11-27).
 */
export function choiceSource(choice: OrchestrationChoice): string {
  const heading = findModel(choice.model)?.provider?.name;
  const agent = HARNESS_TITLE[choice.harness];
  return heading && heading !== agent ? `${agent} · ${heading}` : agent;
}

function effortForAssignmentChoice(choice: OrchestrationChoice) {
  const model = findModel(choice.model);
  return model?.harness === choice.harness ? modelEffortSetting(model) : undefined;
}

function assignmentSettingsFor(
  choice: OrchestrationChoice,
  selected: OrchestrationChoice | undefined,
  taskSettings: Record<string, string> | undefined,
  effortValue?: string,
) {
  const model = findModel(choice.model);
  if (!model || model.harness !== choice.harness) return {};
  const setting = modelEffortSetting(model);
  return mergeModelSettings(model, {
    ...(choice === selected ? taskSettings : undefined),
    ...(setting && effortValue ? { [setting.id]: effortValue } : {}),
  });
}

function handleAssignmentSearchKey(params: {
  event: ReactKeyboardEvent<HTMLInputElement>;
  inEffort: boolean;
  effort: ReturnType<typeof effortForAssignmentChoice>;
  effortActive: number;
  matches: OrchestrationChoice[];
  activeChoice: OrchestrationChoice | undefined;
  setEffortActive: React.Dispatch<React.SetStateAction<number>>;
  setActive: React.Dispatch<React.SetStateAction<number>>;
  setInEffort: (v: boolean) => void;
  onPickWithEffort: (choice: OrchestrationChoice, effortVal: string) => void;
  onOpenEffortOrPick: (choice: OrchestrationChoice) => void;
}) {
  const { event, inEffort, effort, effortActive, matches, activeChoice } = params;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    event.stopPropagation();
    const step = event.key === "ArrowDown" ? 1 : -1;
    if (inEffort && effort?.options.length) {
      params.setEffortActive((index) => (index + step + effort.options.length) % effort.options.length);
      return;
    }
    if (matches.length) params.setActive((index) => Math.min(matches.length - 1, Math.max(0, index + step)));
    return;
  }
  if (event.key === "ArrowRight") {
    event.preventDefault();
    event.stopPropagation();
    if (effort?.options.length) params.setInEffort(true);
    return;
  }
  if (event.key === "ArrowLeft" && inEffort) {
    event.preventDefault();
    event.stopPropagation();
    params.setInEffort(false);
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    event.stopPropagation();
    if (inEffort) {
      const option = effort?.options[effortActive];
      if (activeChoice && option) params.onPickWithEffort(activeChoice, option.value);
      return;
    }
    if (activeChoice) params.onOpenEffortOrPick(activeChoice);
  }
}

function useAssignmentModelEffects(params: {
  open: boolean;
  search: React.RefObject<HTMLInputElement | null>;
  activeRow: HTMLButtonElement | null;
  effort: ReturnType<typeof effortForAssignmentChoice>;
  selectedEffortValue: string | undefined;
  setEffortActive: (index: number) => void;
}) {
  useEffect(() => {
    if (!params.open) return;
    params.search.current?.focus({ preventScroll: true });
    const frame = requestAnimationFrame(() => params.search.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [params.open]);
  useEffect(() => {
    params.activeRow?.scrollIntoView({ block: "nearest" });
  }, [params.activeRow]);
  useEffect(() => {
    const idx = params.effort ? params.effort.options.findIndex((option) => option.value === params.selectedEffortValue) : -1;
    params.setEffortActive(idx >= 0 ? idx : 0);
  }, [params.effort, params.selectedEffortValue]);
}

function resolveSelectedEffortValue(
  effort: ReturnType<typeof effortForAssignmentChoice>,
  activeChoice: OrchestrationChoice | undefined,
  selected: OrchestrationChoice | undefined,
  taskSettings: Record<string, string> | undefined,
): string | undefined {
  if (!effort) return undefined;
  return activeChoice === selected ? (taskSettings?.[effort.id] ?? effort.value) : effort.value;
}

function AssignmentModel({
  task,
  choices,
  leadHarness,
  role,
  onChange,
}: {
  task: ProposedTask;
  choices: OrchestrationChoice[];
  leadHarness?: HarnessId;
  role: "builder" | "reader";
  onChange(
    choice: OrchestrationChoice,
    modelSettings: Record<string, string>,
    providerAccountId?: string,
  ): void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<HarnessId>(task.harness);
  const [active, setActive] = useState(0);
  const [effortActive, setEffortActive] = useState(0);
  const [inEffort, setInEffort] = useState(false);
  const [activeRow, setActiveRow] = useState<HTMLButtonElement | null>(null);
  const [pendingAccounts, setPendingAccounts] = useState<Record<string, string>>({});
  const [, setAccountsTick] = useState(0);
  useEffect(() => {
    const unsubAccounts = subscribeProviderAccounts(() => setAccountsTick((n) => n + 1));
    const unsubLimits = subscribeRateLimits(() => setAccountsTick((n) => n + 1));
    return () => {
      unsubAccounts();
      unsubLimits();
    };
  }, []);
  useSyncExternalStore(
    subscribeSlotProviderAccounts,
    slotProviderAccountsRevision,
    slotProviderAccountsRevision,
  );
  const anchor = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);

  // Ordered distinct companies (harnesses) present in this card's allowed catalog.
  const tabs: HarnessId[] = [];
  for (const choice of choices) {
    if (!tabs.includes(choice.harness)) tabs.push(choice.harness);
  }
  const activeTab: HarnessId = tabs.includes(tab) ? tab : (tabs[0] ?? task.harness);
  const trimmedQuery = query.trim().toLowerCase();
  const selected = choices.find((choice) => choice.harness === task.harness && choice.model === task.model);
  // Typing searches across all companies; empty query shows only the selected company tab (same as main ModelPicker).
  const matches = trimmedQuery
    ? choices.filter((choice) =>
        `${choice.name} ${choice.model} ${choiceSource(choice)}`.toLowerCase().includes(trimmedQuery),
      )
    : choices.filter((choice) => choice.harness === activeTab);
  const activeChoice = matches[active];
  const effort = activeChoice ? effortForAssignmentChoice(activeChoice) : undefined;
  const selectedEffortValue = resolveSelectedEffortValue(effort, activeChoice, selected, task.modelSettings);
  const selectedModel = selected ? findModel(selected.model) : undefined;
  const selectedEffortLabel =
    selectedModel?.harness === selected?.harness ? modelEffortLabel(selectedModel!, task.modelSettings) : undefined;

  const accountFor = (harness: HarnessId, modelId?: string): string => {
    if (!supportsProviderAccounts(harness)) return DEFAULT_PROVIDER_ACCOUNT_ID;
    const pending = pendingAccounts[harness];
    if (pending && providerAccountExists(harness, pending)) return pending;
    if (
      harness === task.harness &&
      task.providerAccountId &&
      providerAccountExists(harness, task.providerAccountId)
    ) {
      return task.providerAccountId;
    }
    if (leadHarness) {
      const roleOverride = explicitSlotProviderAccountId(
        orchRoleAccountSlotKey(leadHarness, role),
        harness,
      );
      if (roleOverride) return roleOverride;
    }
    const best = bestAccountIdForHarness(harness, Date.now(), modelId);
    return best || selectedProviderAccountId(harness, undefined);
  };
  const taskAccounts = supportsProviderAccounts(task.harness)
    ? providerAccounts(task.harness)
    : [];
  const showAccountBadge = taskAccounts.length > 1;
  const activeTaskAccountId = showAccountBadge
    ? accountFor(task.harness, task.model)
    : DEFAULT_PROVIDER_ACCOUNT_ID;
  const activeTaskAccountLabel =
    showAccountBadge && supportsProviderAccounts(task.harness)
      ? providerAccountLabel(task.harness, activeTaskAccountId)
      : undefined;

  useAssignmentModelEffects({ open, search, activeRow, effort, selectedEffortValue, setEffortActive });

  const pick = (choice: OrchestrationChoice, modelSettings: Record<string, string>, acctOverride?: string) => {
    const resolvedAcct = supportsProviderAccounts(choice.harness)
      ? (acctOverride ?? accountFor(choice.harness, choice.model))
      : undefined;
    onChange(choice, modelSettings, resolvedAcct);
    setOpen(false);
    setInEffort(false);
    anchor.current?.focus();
  };
  const openEffortOrPick = (choice: OrchestrationChoice) => {
    if (effortForAssignmentChoice(choice)?.options.length) setInEffort(true);
    else pick(choice, assignmentSettingsFor(choice, selected, task.modelSettings));
  };
  const showSubmenu = Boolean(open && inEffort && activeRow && activeChoice && findModel(activeChoice.model)?.harness === activeChoice.harness && effort);

  return (
    <div className="relative min-w-0">
      <button
        type="button" ref={anchor} aria-label={`Model for ${task.title}`} aria-expanded={open}
        onClick={() => {
          setQuery("");
          setTab(task.harness);
          const tabMatches = choices.filter((c) => c.harness === task.harness);
          const idx = selected ? tabMatches.indexOf(selected) : 0;
          setActive(idx >= 0 ? idx : 0);
          setInEffort(false);
          setOpen(!open);
        }}
        className="flex h-7 max-w-full items-center gap-1.5 rounded-md bg-content/5 px-2 text-[11px] text-content/60 hover:bg-content/10 hover:text-content"
      >
        <HarnessIcon harness={task.harness} className="size-3.5 shrink-0" />
        <span className="truncate">
          {selected?.name ?? task.model}
          {selectedEffortLabel ? ` · ${selectedEffortLabel}` : ""}
          {activeTaskAccountLabel ? ` · ${activeTaskAccountLabel}` : ""}
        </span>
        <ChevronDown className="size-3 shrink-0" />
      </button>
      {open ? (
        <AssignmentModelPopover
          anchor={anchor} searchRef={search} query={query} tabs={tabs} activeTab={activeTab}
          matches={matches} active={active} inEffort={inEffort} selected={selected}
          activeAccountId={accountFor(activeTab, selected?.harness === activeTab ? selected.model : undefined)}
          onSelectTab={(nextTab) => { setTab(nextTab); setQuery(""); setActive(0); setInEffort(false); }}
          onSelectAccount={(accountId) => {
            setPendingAccounts((prev) => ({ ...prev, [activeTab]: accountId }));
            // If switching account on the task's current company, apply immediately without closing or changing model.
            if (activeTab === task.harness && selected) {
              onChange(selected, task.modelSettings ?? {}, accountId);
            }
          }}
          onDismiss={() => { setOpen(false); setInEffort(false); }}
          onQueryChange={(q) => { setQuery(q); setActive(0); setInEffort(false); }}
          onSearchKey={(event) => handleAssignmentSearchKey({
            event, inEffort, effort, effortActive, matches, activeChoice, setEffortActive, setActive, setInEffort,
            onPickWithEffort: (c, v) => pick(c, assignmentSettingsFor(c, selected, task.modelSettings, v)),
            onOpenEffortOrPick: openEffortOrPick,
          })}
          onHoverRow={(index, choice) => { setActive(index); setInEffort(Boolean(effortForAssignmentChoice(choice)?.options.length)); }}
          onClickRow={(index, choice) => { setActive(index); openEffortOrPick(choice); }}
          setActiveRow={setActiveRow}
        />
      ) : null}
      {showSubmenu ? (
        <AssignmentEffortSubmenu
          activeRow={activeRow!} activeChoice={activeChoice!} effort={effort!} effortActive={effortActive}
          selectedEffortValue={selectedEffortValue} onHoverMenu={() => setInEffort(true)} onHoverOption={setEffortActive}
          onPickOption={(val) => pick(activeChoice!, assignmentSettingsFor(activeChoice!, selected, task.modelSettings, val))}
        />
      ) : null}
    </div>
  );
}

function AssignmentModelPopover(props: {
  anchor: React.RefObject<HTMLButtonElement | null>;
  searchRef: React.RefObject<HTMLInputElement | null>;
  query: string;
  tabs: HarnessId[];
  activeTab: HarnessId;
  activeAccountId: string;
  matches: OrchestrationChoice[];
  active: number;
  inEffort: boolean;
  selected: OrchestrationChoice | undefined;
  onSelectTab: (tab: HarnessId) => void;
  onSelectAccount: (accountId: string) => void;
  onDismiss: () => void;
  onQueryChange: (q: string) => void;
  onSearchKey: (e: ReactKeyboardEvent<HTMLInputElement>) => void;
  onHoverRow: (index: number, choice: OrchestrationChoice) => void;
  onClickRow: (index: number, choice: OrchestrationChoice) => void;
  setActiveRow: (el: HTMLButtonElement | null) => void;
}) {
  const listOverscroll = useLockOverscroll<HTMLDivElement>();
  const searching = props.query.trim().length > 0;
  const showAccountBar = !searching && supportsProviderAccounts(props.activeTab);
  // Group models by sub-provider heading when browsing Incode API services so users don't scroll a flat dump.
  const showGroupHeadings = !searching && props.activeTab === "incode";
  let lastHeading = "";

  return (
    <Popover
      anchor={props.anchor}
      side="bottom"
      align="start"
      width={340}
      maxHeight={360}
      ignore="[data-assignment-model-target]"
      onDismiss={props.onDismiss}
      data-model-picker
      data-assignment-model-target
      className="flex overflow-hidden"
    >
      {props.tabs.length > 1 ? (
        <div
          role="tablist"
          aria-label="Companies"
          aria-orientation="vertical"
          className="flex shrink-0 flex-col gap-1 border-r border-stroke bg-content/[0.02] p-1.5"
        >
          {props.tabs.map((harness) => {
            const isSelected = !searching && harness === props.activeTab;
            return (
              <button
                key={harness}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-label={HARNESS_TITLE[harness]}
                title={HARNESS_TITLE[harness]}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => props.onSelectTab(harness)}
                className={`flex size-8 items-center justify-center rounded-md transition-colors ${
                  isSelected
                    ? "bg-selection text-content"
                    : "text-content/55 hover:bg-content/8 hover:text-content"
                }`}
              >
                <HarnessIcon harness={harness} className="size-4" />
              </button>
            );
          })}
        </div>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <label className="flex shrink-0 items-center gap-2 border-b border-stroke px-3 py-2 text-content/50">
          <Search className="size-3.5 shrink-0" strokeWidth={1.75} />
          <input
            ref={props.searchRef}
            type="text"
            aria-label="Search assignment models"
            placeholder={`Search ${searching ? "all companies" : HARNESS_TITLE[props.activeTab]}…`}
            spellCheck={false}
            autoComplete="off"
            value={props.query}
            onChange={(event) => props.onQueryChange(event.target.value)}
            onKeyDown={props.onSearchKey}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-content outline-none placeholder:text-content/40"
          />
        </label>
        {showAccountBar && supportsProviderAccounts(props.activeTab) ? (
          <ModelFlyoutAccountBar
            provider={props.activeTab}
            activeAccountId={props.activeAccountId}
            activeModel={props.selected?.harness === props.activeTab ? props.selected.model : undefined}
            onSelectAccount={props.onSelectAccount}
          />
        ) : null}
        <div
          ref={listOverscroll}
          role="listbox"
          aria-label="Assignment models"
          className="min-h-0 flex-1 overflow-y-auto overscroll-none p-1"
        >
          {props.matches.map((choice, index) => {
            const hasEffort = Boolean(effortForAssignmentChoice(choice)?.options.length);
            const subHeading = showGroupHeadings ? (findModel(choice.model)?.provider?.name ?? "") : "";
            const renderHeading = Boolean(subHeading && subHeading !== lastHeading);
            if (subHeading) lastHeading = subHeading;
            return (
              <div key={`${choice.harness}:${choice.model}`}>
                {renderHeading ? (
                  <div className="px-2 pb-0.5 pt-2 text-[10px] font-medium uppercase tracking-wider text-content/40">
                    {subHeading}
                  </div>
                ) : null}
                <button
                  ref={index === props.active ? props.setActiveRow : undefined}
                  type="button"
                  role="option"
                  aria-selected={choice === props.selected}
                  aria-haspopup={hasEffort ? "menu" : undefined}
                  aria-expanded={index === props.active && props.inEffort}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => props.onHoverRow(index, choice)}
                  onClick={() => props.onClickRow(index, choice)}
                  className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left ${
                    index === props.active ? "bg-selection" : ""
                  }`}
                >
                  <HarnessIcon harness={choice.harness} className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] leading-tight text-content">{choice.name}</span>
                    {searching ? (
                      <span className="mt-0.5 block truncate text-[11px] leading-tight text-content/45">{choiceSource(choice)}</span>
                    ) : null}
                  </span>
                  {choice === props.selected ? <Check className="size-3.5 shrink-0 text-content/55" strokeWidth={2} /> : null}
                  {hasEffort ? <ChevronRight className="size-3.5 shrink-0 text-content/40" strokeWidth={1.75} /> : null}
                </button>
              </div>
            );
          })}
          {!props.matches.length ? <p className="px-2 py-3 text-[12px] text-content/45">No matching models</p> : null}
        </div>
      </div>
    </Popover>
  );
}

function AssignmentEffortSubmenu(props: {
  activeRow: HTMLButtonElement;
  activeChoice: OrchestrationChoice;
  effort: NonNullable<ReturnType<typeof effortForAssignmentChoice>>;
  effortActive: number;
  selectedEffortValue: string | undefined;
  onHoverMenu: () => void;
  onHoverOption: (index: number) => void;
  onPickOption: (value: string) => void;
}) {
  return (
    <Popover
      anchor={props.activeRow}
      side="right"
      gap={-4}
      width={200}
      layer={LAYER.submenu}
      role="menu"
      aria-label={`${props.activeChoice.name} effort`}
      ignore="[data-assignment-model-target]"
      onMouseEnter={props.onHoverMenu}
      data-assignment-model-target
      className="p-1 font-sans"
    >
      {props.effort.options.map((option, index) => {
        const selectedOption = option.value === props.selectedEffortValue;
        return (
          <button
            key={option.value}
            type="button"
            role="menuitemradio"
            aria-checked={selectedOption}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => props.onHoverOption(index)}
            onClick={() => props.onPickOption(option.value)}
            className={`flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] text-content ${
              index === props.effortActive ? "bg-selection" : "hover:bg-content/5"
            }`}
          >
            <span className="min-w-0 flex-1 truncate">{option.label}</span>
            {selectedOption ? <Check className="size-3.5 shrink-0 text-content/50" strokeWidth={2} /> : null}
          </button>
        );
      })}
    </Popover>
  );
}

function WorkerHelp() {
  const [hovered, setHovered] = useState(false);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        type="button"
        ref={anchor}
        aria-label="What parallel workers means"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setHovered(true)}
        onBlur={() => setHovered(false)}
        className="grid size-4 shrink-0 place-items-center rounded-full text-content/35 hover:text-content/70"
      >
        <CircleHelp className="size-3.5" strokeWidth={1.75} />
      </button>
      {(hovered || open) && (
        <Popover
          anchor={anchor}
          side="top"
          align="start"
          width={250}
          onDismiss={() => setOpen(false)}
          className={`px-2.5 py-2 ${open ? "" : "pointer-events-none"}`}
        >
          <div className="text-[12px] leading-4 text-content">
            How many workers run at once
          </div>
          <div className="mt-1 text-[11px] leading-4 text-content/50">
            The rest of the tasks wait their turn, and a task that depends on
            another waits for it either way. Every worker edits this same
            project folder, so a lower number means fewer changes landing in it
            at the same time.
          </div>
        </Popover>
      )}
    </>
  );
}

function InstructionsField({
  label,
  value,
  className,
  onChange,
}: {
  label: string;
  value: string;
  className: string;
  onChange(value: string): void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const lockOverscroll = useLockOverscroll<HTMLTextAreaElement>();
  // The same growth the composer uses: fit the text, stop at `max-h-40` and
  // scroll from there. The value is controlled, so one layout effect covers
  // typing and edits that arrive from the lead alike.
  useLayoutEffect(() => {
    if (ref.current) resizeComposer(ref.current);
  }, [value]);
  return (
    <textarea
      ref={(el) => {
        ref.current = el;
        lockOverscroll(el);
      }}
      rows={1}
      aria-label={label}
      className={`${className} max-h-40 resize-none overscroll-none`}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

export function OrchestrationPreview({
  block,
  busy,
}: {
  block: Block;
  busy?: boolean;
}) {
  const actions = useContext(OrchestrationActions);
  const workers = useContext(OrchestrationWorkers);
  const runs = useSyncExternalStore(orchestrator.subscribe, orchestrator.snapshot, orchestrator.snapshot);
  const proposal = block.orchestration!;
  const leadHarness = workers.sessions?.find((session) => session.id === proposal.leadId)?.harness;
  const run = runs.find((entry) => entry.leadId === proposal.leadId && entry.proposalId === block.id);
  const [pending, setPending] = useState(false);
  const [waiting, setWaiting] = useState<string>();
  const [error, setError] = useState<string>();
  const [expanded, setExpanded] = useState<string[]>([]);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    if (actions) void orchestrator.hydrate(proposal.leadId).catch((reason: unknown) => setError(String(reason)));
  }, [actions, proposal.leadId]);

  const editable = proposal.status === "ready" && !run && !pending && !busy && !!actions;
  const planning = proposal.status === "planning";
  const starting = pending || proposal.status === "starting";

  const onConfirmGo = async () => {
    setPending(true);
    setError(undefined);
    try {
      const outcome = await ensureOnce(proposal.checkoutCwd ?? proposal.cwd, undefined, true, setWaiting);
      const blocker = repositoryBlocker(outcome);
      if (blocker) throw new Error(blocker);
      setWaiting("Starting work…");
      await actions!.confirm(proposal.leadId, block.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPending(false);
      setWaiting(undefined);
    }
  };
  const change = (id: string, patch: Partial<ProposedTask>) => {
    setError(undefined);
    actions?.update(proposal.leadId, block.id, {
      ...proposal,
      tasks: proposal.tasks.map((task) => (task.id === id ? { ...task, ...patch } : task)),
    });
  };
  const displayError = error ?? proposal.error;

  return (
    <div
      className="mb-2 overflow-hidden rounded-xl border border-content/10 bg-content/3 font-sans"
      aria-label="Orchestration proposal"
      data-orchestration-review
    >
      <OrchestrationPreviewHeader
        proposal={proposal} blockId={block.id} run={run} busy={busy} editable={editable}
        planning={planning} starting={starting} waiting={waiting} actions={actions} onConfirmGo={() => void onConfirmGo()}
      />
      <OrchestrationStatusBanner proposal={proposal} planning={planning} />
      <OrchestrationTasksList
        proposal={proposal} leadHarness={leadHarness} showAll={showAll} expanded={expanded} editable={editable}
        onToggleShowAll={() => setShowAll(!showAll)}
        onToggleExpanded={(id) => setExpanded((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))}
        onChange={change}
      />
      {displayError ? <p role="alert" className="px-3 py-2 text-[12px] text-red-400">{displayError}</p> : null}
      {!planning ? (
        <OrchestrationPreviewFooter
          proposal={proposal} runStatus={run?.status} editable={editable}
          onMaxWorkersChange={(maxWorkers) =>
            actions?.update(proposal.leadId, block.id, { ...proposal, settings: { ...proposal.settings, maxWorkers } })
          }
        />
      ) : null}
    </div>
  );
}

function OrchestrationTasksList(props: {
  proposal: NonNullable<Block["orchestration"]>;
  leadHarness?: HarnessId;
  showAll: boolean;
  expanded: string[];
  editable: boolean;
  onToggleShowAll: () => void;
  onToggleExpanded: (id: string) => void;
  onChange: (id: string, patch: Partial<ProposedTask>) => void;
}) {
  const { proposal, leadHarness, showAll, expanded, editable, onToggleShowAll, onToggleExpanded, onChange } = props;
  const visible = showAll ? proposal.tasks : proposal.tasks.slice(0, 3);
  return (
    <>
      {proposal.tasks.length > 0 ? (
        <ul className="border-t border-stroke py-1">
          {visible.map((task) => {
            const readerRole = proposal.settings.roles?.reader;
            const builderRole = proposal.settings.roles?.builder;
            const isReader =
              task.files.length === 0 ||
              Boolean(
                readerRole &&
                  readerRole.harness === task.harness &&
                  readerRole.model === task.model &&
                  !(builderRole && builderRole.harness === task.harness && builderRole.model === task.model),
              );
            return (
              <ProposedTaskRow
                key={task.id} task={task} index={proposal.tasks.indexOf(task)} allTasks={proposal.tasks}
                choices={proposal.settings.choices} bars={proposal.settings.bars}
                leadHarness={leadHarness} role={isReader ? "reader" : "builder"}
                open={expanded.includes(task.id)} editable={editable}
                onToggleOpen={() => onToggleExpanded(task.id)}
                onChange={(patch) => onChange(task.id, patch)}
              />
            );
          })}
        </ul>
      ) : null}
      {proposal.tasks.length > 3 ? (
        <button
          type="button" aria-expanded={showAll} onClick={onToggleShowAll}
          className="flex h-8 w-full items-center gap-1.5 border-t border-stroke px-3 text-left text-[11px] text-content/45 hover:bg-content/5 hover:text-content/70"
        >
          {showAll ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          {showAll
            ? "Show fewer tasks"
            : `Show ${proposal.tasks.length - 3} more ${proposal.tasks.length === 4 ? "task" : "tasks"}`}
        </button>
      ) : null}
    </>
  );
}

function OrchestrationStatusBanner({
  proposal,
  planning,
}: {
  proposal: NonNullable<Block["orchestration"]>;
  planning: boolean;
}) {
  return (
    <>
      {!planning && proposal.explanation ? (
        <p className="whitespace-pre-line px-3 pb-2.5 text-[12.5px] leading-5 text-content/75" data-orchestration-explanation>
          {proposal.explanation}
        </p>
      ) : null}
      {proposal.status === "replaced" ? (
        <p className="px-3 pb-2.5 text-[12px] leading-5 text-content/50" data-orchestration-replaced>
          Replaced by a newer plan after Research more. Use the newest card.
        </p>
      ) : null}
      {proposal.status === "starting" ? (
        <p className="px-3 pb-2.5 text-[12px] leading-5 text-content/60" data-orchestration-starting>
          Go confirmed — starting work now…
        </p>
      ) : null}
      {planning ? (
        <p className="px-3 pb-2.5 text-[12px] leading-5 text-content/50">
          {proposal.settings.choices.length
            ? "Incord is creating your Go card — choosing tasks and worker models. Review the assignments here before pressing Go."
            : "Incord is creating your Go card — checking available harnesses and models…"}
        </p>
      ) : null}
    </>
  );
}

function OrchestrationPreviewHeader(props: {
  proposal: NonNullable<Block["orchestration"]>;
  blockId: string;
  run: ReturnType<typeof orchestrator.snapshot>[number] | undefined;
  busy?: boolean;
  editable: boolean;
  planning: boolean;
  starting: boolean;
  waiting: string | undefined;
  actions: React.ContextType<typeof OrchestrationActions>;
  onConfirmGo: () => void;
}) {
  const { proposal, blockId, run, busy, editable, planning, starting, waiting, actions, onConfirmGo } = props;
  const est = planEstimate(proposal.tasks);
  const cost = planCost(proposal.tasks, proposal.settings.choices);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2.5 px-3 py-2.5">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-content/8 text-content/55">
        {planning || proposal.status === "starting" ? (
          <CircleDashed className="size-4 animate-spin" />
        ) : (
          <MessageMultiple className="size-4" strokeWidth={1.75} />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium leading-tight text-content/90">
          {planning ? "Planning assignments…" : proposal.title}
        </div>
        <div className="mt-1 flex items-center gap-1.5 text-[11px] leading-tight text-content/45">
          <HarnessIcon harness={proposal.author.harness} className="size-3 shrink-0" />
          <span className="truncate" title={HARNESS_TITLE[proposal.author.harness]}>
            Lead · {proposal.author.name}
          </span>
          {!!proposal.tasks.length && (
            <span className="shrink-0">
              · {proposal.tasks.length} {proposal.tasks.length === 1 ? "task" : "tasks"}
            </span>
          )}
          {est.total ? (
            <span className="shrink-0" title="The lead's estimate of the model use this plan needs">
              · about {formatEstimate(est.total)}
              {est.missing ? ` + ${est.missing} not estimated` : ""}
            </span>
          ) : null}
          {cost.total ? (
            <span
              className="shrink-0"
              data-orchestration-cost
              title="Estimated at each model's list price, three input tokens to one output; the real cost depends on the work"
            >
              · about {formatUsd(cost.total)}
              {cost.missing ? ` + ${cost.missing} not priced` : ""}
            </span>
          ) : null}
        </div>
      </div>
      <OrchestrationHeaderActions
        proposal={proposal} blockId={blockId} run={run} busy={busy}
        editable={editable} starting={starting} waiting={waiting} actions={actions} onConfirmGo={onConfirmGo}
      />
    </div>
  );
}

function OrchestrationHeaderActions(props: {
  proposal: NonNullable<Block["orchestration"]>;
  blockId: string;
  run: ReturnType<typeof orchestrator.snapshot>[number] | undefined;
  busy?: boolean;
  editable: boolean;
  starting: boolean;
  waiting: string | undefined;
  actions: React.ContextType<typeof OrchestrationActions>;
  onConfirmGo: () => void;
}) {
  const { proposal, blockId, run, busy, editable, starting, waiting, actions, onConfirmGo } = props;
  const secondary = "btn btn-sm";
  if (run) {
    return (
      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        <button
          className={secondary}
          onClick={() =>
            actions?.openAgents?.(
              run.tasks.map((task) => ({
                sessionId: task.sessionId,
                leadId: run.leadId,
                title: task.title,
                harness: task.harness,
              })),
            )
          }
        >
          View agents
        </button>
      </div>
    );
  }
  const canStart = proposal.status === "ready" || proposal.status === "starting";
  return (
    <div className="ml-auto flex shrink-0 items-center gap-0.5">
      {proposal.status === "invalid" ? (
        <button className={secondary} disabled={busy || !actions} onClick={() => actions?.retry(proposal.leadId, blockId)}>
          Try again
        </button>
      ) : null}
      {proposal.status === "ready" && actions?.talkMore ? (
        <button className={secondary} disabled={!editable} onClick={() => actions.talkMore?.(proposal.leadId, blockId)}>
          Talk more
        </button>
      ) : null}
      {proposal.status === "ready" && actions?.researchMore ? (
        <button className={secondary} disabled={!editable} onClick={() => actions.researchMore?.(proposal.leadId, blockId)}>
          Research more
        </button>
      ) : null}
      {canStart ? (
        <button className="btn btn-primary btn-sm" disabled={!editable} onClick={onConfirmGo}>
          <Play className="size-3" strokeWidth={1.75} />
          {starting ? (waiting ?? "Starting…") : "Go"}
        </button>
      ) : null}
    </div>
  );
}

function ProposedTaskRow(props: {
  task: ProposedTask;
  index: number;
  allTasks: ProposedTask[];
  choices: OrchestrationChoice[];
  bars: NonNullable<Block["orchestration"]>["settings"]["bars"];
  leadHarness?: HarnessId;
  role: "builder" | "reader";
  open: boolean;
  editable: boolean;
  onToggleOpen: () => void;
  onChange: (patch: Partial<ProposedTask>) => void;
}) {
  const { task, index, allTasks, choices, bars, leadHarness, role, open, editable, onToggleOpen, onChange } = props;
  const taskChoice = choices.find((choice) => choice.harness === task.harness && choice.model === task.model);
  const taskModel = findModel(task.model);
  const taskEffort = taskModel?.harness === task.harness ? modelEffortLabel(taskModel, task.modelSettings) : undefined;
  const cost = taskCost(task, choices);
  return (
    <li>
      <div className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1 hover:bg-content/5">
        <button
          type="button"
          aria-label={`Details for ${task.title}`}
          aria-expanded={open}
          onClick={onToggleOpen}
          className="flex min-w-0 flex-1 items-center gap-2 py-1 text-left text-content/65 hover:text-content"
        >
          {open ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
          <span className="truncate text-[12px]" title={task.title}>
            {task.title}
          </span>
        </button>
        {(task.difficulty || cost !== undefined) && (
          <span className="shrink-0 text-[11px] text-content/45" data-task-cost>
            {task.difficulty ?? ""}
            {task.difficulty && cost !== undefined ? " · " : ""}
            {cost !== undefined ? `~${formatUsd(cost)}` : ""}
          </span>
        )}
        <div className="max-w-[60%] min-w-0">
          {editable ? (
            <AssignmentModel
              task={task}
              choices={choices}
              leadHarness={leadHarness}
              role={role}
              onChange={(choice, modelSettings, providerAccountId) =>
                onChange({
                  harness: choice.harness,
                  model: choice.model,
                  modelSettings,
                  ...(providerAccountId !== undefined ? { providerAccountId } : {}),
                })
              }
            />
          ) : (
            <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-content/50" title={HARNESS_TITLE[task.harness]}>
              <HarnessIcon harness={task.harness} className="size-3 shrink-0" />
              <span className="truncate">
                {taskChoice?.name ?? task.model}
                {taskEffort ? ` · ${taskEffort}` : ""}
              </span>
            </span>
          )}
        </div>
      </div>
      {open ? (
        <ProposedTaskDetails
          task={task}
          index={index}
          allTasks={allTasks}
          taskChoice={taskChoice}
          bars={bars}
          editable={editable}
          onChange={onChange}
        />
      ) : null}
    </li>
  );
}

function ProposedTaskDetails(props: {
  task: ProposedTask;
  index: number;
  allTasks: ProposedTask[];
  taskChoice: OrchestrationChoice | undefined;
  bars: NonNullable<Block["orchestration"]>["settings"]["bars"];
  editable: boolean;
  onChange: (patch: Partial<ProposedTask>) => void;
}) {
  const { task, index, allTasks, taskChoice, bars, editable, onChange } = props;
  const field =
    "w-full rounded-md border border-content/12 bg-background-base/40 px-2 py-1.5 text-[12px] leading-5 text-content outline-none placeholder:text-content/35 focus:border-content/30";
  const fieldLabel = "mb-1 block text-[11px] leading-tight text-content/45";
  return (
    <div className="space-y-2.5 px-3 pb-3 pl-8 text-[11px] leading-4 text-content/45">
      {editable ? (
        <>
          <label className="block">
            <span className={fieldLabel}>Task</span>
            <input
              aria-label={`Title for task ${index + 1}`}
              className={field}
              value={task.title}
              onChange={(event) => onChange({ title: event.target.value })}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>Instructions</span>
            <InstructionsField
              label={`Instructions for task ${index + 1}`}
              value={task.prompt}
              className={field}
              onChange={(prompt) => onChange({ prompt })}
            />
          </label>
        </>
      ) : (
        <p className="whitespace-pre-wrap text-[12px] leading-5 text-content/60">{task.prompt}</p>
      )}
      {task.test ? (
        <p className="whitespace-pre-wrap">
          <span className={fieldLabel}>Tested by</span> {task.test}
        </p>
      ) : null}
      {task.estimate !== undefined ? <p>Estimate · about {formatEstimate(task.estimate)}</p> : null}
      {taskChoice?.rating ? <p data-task-rating>Model · {taskModelLine(task, taskChoice, bars)}</p> : null}
      {!!task.dependsOn.length && (
        <p>
          After · {task.dependsOn.map((id) => allTasks.find((entry) => entry.id === id)?.title ?? id).join(", ")}
        </p>
      )}
    </div>
  );
}

function OrchestrationPreviewFooter({
  proposal,
  runStatus,
  editable,
  onMaxWorkersChange,
}: {
  proposal: NonNullable<Block["orchestration"]>;
  runStatus: string | undefined;
  editable: boolean;
  onMaxWorkersChange: (maxWorkers: number) => void;
}) {
  const statusLabel =
    runStatus ??
    (proposal.status === "approved"
      ? "Approved"
      : proposal.status === "ready"
        ? "Awaiting confirmation"
        : proposal.status === "replaced"
          ? "Replaced"
          : "");
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stroke px-3 py-2 text-[11px] text-content/45">
      <div className="flex items-center gap-1.5">
        {editable ? (
          <>
            <span>Parallel workers</span>
            <div role="radiogroup" aria-label="Parallel workers" className="flex items-center gap-0.5 rounded-md bg-content/5 p-0.5">
              {Array.from({ length: proposal.settings.workerLimit ?? MAX_WORKERS }, (_, i) => i + 1).map((number) => (
                <button
                  key={number}
                  type="button"
                  role="radio"
                  aria-checked={proposal.settings.maxWorkers === number}
                  onClick={() => onMaxWorkersChange(number)}
                  className={`grid size-5 place-items-center rounded-[5px] text-[11px] leading-none tabular-nums ${
                    proposal.settings.maxWorkers === number
                      ? "bg-selection-hover font-medium text-content"
                      : "text-content/45 hover:bg-content/8 hover:text-content"
                  }`}
                >
                  {number}
                </button>
              ))}
            </div>
          </>
        ) : (
          <span>{proposal.settings.maxWorkers} parallel</span>
        )}
        <WorkerHelp />
      </div>
      <span>{statusLabel} · Shared project folder</span>
    </div>
  );
}
