// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import "./QuickModelSelector.css";
import { QuickPermissions } from "./QuickPermissions";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { emit } from "@tauri-apps/api/event";
import { Check, RotateCcw, Search, Star, Zap } from "../../../shared/ui/icons";
import {
  findModel,
  getModelSnapshot,
  getPickerVisibilitySnapshot,
  loadFavoriteModels,
  modelEffortSetting,
  modelsFor,
  preferredModelSettings,
  saveFavoriteModels,
  showProviderInModelPicker,
  subscribeModels,
  subscribePickerVisibility,
  type AgentModel,
  type ModelPickerTab,
} from "../../sessions/model/models";
import {
  HARNESSES,
  HARNESS_TITLE,
  type HarnessId,
  type RuntimeMode,
} from "../../sessions/model/session";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import { setActiveCli } from "../../providers/model/activeCli";
import {
  getStandingRevision,
  modelDisabledReason,
  subscribeStanding,
  type ModelDisabledReason,
} from "../../providers/model/cliFallback";
import {
  getCreditsRevision,
  refreshApiCredits,
  refreshIncordCredits,
  subscribeCredits,
} from "../../providers/model/incordCredits";
import { getAllRateLimits, subscribeRateLimits } from "../../providers/model/rateLimitsCache";
import {
  filterQuickModels,
  QUICK_COMPOSER_CATALOG_REQUEST_EVENT,
} from "../model/quickComposer";

type Props = {
  model: AgentModel;
  values: Record<string, string>;
  availableHarnesses: HarnessId[] | null;
  onChange: (model: AgentModel) => void;
  onSettingsChange: (values: Record<string, string>) => void;
  onClose: () => void;
  runtimeMode: RuntimeMode;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
};

function resolveQuickEffortAndFast(model: AgentModel, values: Record<string, string>) {
  const valueFor = (id: string, fallback: string) => values[id] ?? fallback;
  const effort =
    modelEffortSetting(model) ??
    model.settings?.find(
      (setting) => setting.kind === "select" && /^(effort|reasoning effort|reasoning)$/i.test(setting.label),
    );
  const effortIndex = Math.max(
    0,
    effort?.options.findIndex((option) => option.value === valueFor(effort.id, effort.value)) ?? 0,
  );
  const fast = model.settings?.find(
    (setting) => setting.id === "fast" || setting.id === "serviceTier" || /^fast( mode)?$/i.test(setting.label),
  );
  const fastOn = fast?.options.find(
    (option) => /^(true|fast|priority)$/i.test(option.value) || /^(on|fast)$/i.test(option.label),
  )?.value;
  const fastOff = fast?.options.find(
    (option) => /^(false|default|standard|normal)$/i.test(option.value) || /^(off|standard|normal)$/i.test(option.label),
  )?.value;
  const canToggleFast = fast != null && fastOn != null && fastOff != null;
  const fastEnabled = canToggleFast && valueFor(fast.id, fast.value) === fastOn;
  return { effort, effortIndex, fast, fastOn, fastOff, canToggleFast, fastEnabled };
}

function useQuickSelectorEffects(params: {
  searchRef: React.RefObject<HTMLInputElement | null>;
  listRef: React.RefObject<HTMLDivElement | null>;
  visibleTab: ModelPickerTab;
  query: string;
  catalogVersion: number;
  modelId: string;
  favorites: string[];
  models: AgentModel[];
  active: number;
  setActive: (index: number) => void;
}) {
  useEffect(() => {
    params.searchRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (params.visibleTab !== "favorites") void emit(QUICK_COMPOSER_CATALOG_REQUEST_EVENT, params.visibleTab);
  }, [params.visibleTab]);
  useLayoutEffect(() => {
    const selected = params.models.findIndex((item) => item.id === params.modelId);
    params.setActive(selected >= 0 ? selected : 0);
  }, [params.visibleTab, params.query, params.catalogVersion, params.modelId, params.favorites]);
  useLayoutEffect(() => {
    const list = params.listRef.current;
    const row = list?.querySelector<HTMLElement>(`[data-index="${params.active}"]`);
    if (!list || !row) return;
    const bounds = list.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    if (rect.top < bounds.top) list.scrollTop += rect.top - bounds.top;
    else if (rect.bottom > bounds.bottom) list.scrollTop += rect.bottom - bounds.bottom;
  }, [params.active, params.visibleTab, params.query, params.catalogVersion, params.favorites]);
}

function buildQuickModelPool(
  visibleTab: ModelPickerTab,
  favorites: string[],
  providers: HarnessId[],
): AgentModel[] {
  if (visibleTab !== "favorites") return modelsFor(visibleTab);
  return favorites.map(findModel).filter((item): item is AgentModel => !!item && providers.includes(item.harness));
}

/** Inline model browser: providers share the full width above search/results. */
export function QuickModelSelector({
  model,
  values,
  availableHarnesses,
  onChange,
  onSettingsChange,
  onClose,
  runtimeMode,
  onRuntimeModeChange,
}: Props) {
  const catalogVersion = useSyncExternalStore(subscribeModels, getModelSnapshot);
  useSyncExternalStore(subscribePickerVisibility, getPickerVisibilitySnapshot);
  useSyncExternalStore(subscribeRateLimits, getAllRateLimits, getAllRateLimits);
  useSyncExternalStore(subscribeCredits, getCreditsRevision, getCreditsRevision);
  useSyncExternalStore(subscribeStanding, getStandingRevision, getStandingRevision);
  useEffect(() => {
    void refreshApiCredits();
    void refreshIncordCredits();
  }, []);
  const [tab, setTab] = useState<ModelPickerTab>(model.harness);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [favorites, setFavorites] = useState(loadFavoriteModels);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const providers = HARNESSES.filter((id) =>
    showProviderInModelPicker(id, availableHarnesses?.includes(id) ?? false, availableHarnesses != null),
  );
  const tabs: ModelPickerTab[] = ["favorites", ...providers];
  const visibleTab = tabs.includes(tab) ? tab : "favorites";
  const models = filterQuickModels(buildQuickModelPool(visibleTab, favorites, providers), query);
  const cfg = resolveQuickEffortAndFast(model, values);
  const changeSetting = (id: string, value: string) => onSettingsChange({ ...values, [id]: value });
  const resetSettings = () => {
    const defaults = preferredModelSettings(model);
    onSettingsChange({
      ...values,
      ...(cfg.effort ? { [cfg.effort.id]: defaults[cfg.effort.id] } : {}),
      ...(cfg.canToggleFast && cfg.fast ? { [cfg.fast.id]: defaults[cfg.fast.id] } : {}),
    });
  };
  const disabledFor = (item: AgentModel) =>
    modelDisabledReason(item, (id) => availableHarnesses?.includes(id) ?? false);
  const enabled = (item: AgentModel) => disabledFor(item) === null;

  useQuickSelectorEffects({
    searchRef, listRef, visibleTab, query, catalogVersion, modelId: model.id, favorites, models, active, setActive,
  });

  const selectTab = (next: ModelPickerTab) => { setTab(next); setQuery(""); setActive(0); };
  const pick = (item: AgentModel) => {
    if (!enabled(item)) return;
    setActiveCli(item.harness, item.id);
    onChange(item);
  };

  return (
    <section
      aria-label="Model selector"
      className="flex min-h-0 flex-col border-t border-stroke"
      onKeyDown={(event) => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
      }}
    >
      <QuickProviderTabs tabs={tabs} visibleTab={visibleTab} onSelectTab={selectTab} />
      <div className="flex min-h-0">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <QuickModelListSection
            searchRef={searchRef} listRef={listRef} listId={listId} query={query} visibleTab={visibleTab}
            models={models} active={active} selectedModelId={model.id} favorites={favorites}
            disabledFor={disabledFor}
            onQueryChange={(q) => { setQuery(q); setActive(0); }}
            onSetActive={setActive} onPick={pick}
            onToggleFavorite={(id) => {
              const next = favorites.includes(id) ? favorites.filter((x) => x !== id) : [...favorites, id];
              setFavorites(next);
              saveFavoriteModels(next);
            }}
          />
          {cfg.effort && cfg.effort.options.length > 0 ? (
            <QuickEffortFooter cfg={cfg} onChangeSetting={changeSetting} onReset={resetSettings} />
          ) : null}
        </div>
        {model.harness !== "fx" ? (
          <aside className="flex min-h-0 w-1/2 shrink-0 flex-col border-l border-stroke">
            <h3 className="flex h-10 shrink-0 items-center border-b border-stroke px-4 text-[12px] font-medium text-content/55">
              Permissions
            </h3>
            <QuickPermissions embedded value={runtimeMode} onChange={onRuntimeModeChange} onClose={onClose} />
          </aside>
        ) : null}
      </div>
    </section>
  );
}

function QuickProviderTabs({
  tabs,
  visibleTab,
  onSelectTab,
}: {
  tabs: ModelPickerTab[];
  visibleTab: ModelPickerTab;
  onSelectTab: (next: ModelPickerTab) => void;
}) {
  return (
    <nav
      role="tablist"
      aria-label="Providers"
      className="grid h-11 shrink-0 grid-flow-col auto-cols-fr items-center gap-1 border-b border-stroke px-2"
    >
      {tabs.map((id, index) => {
        const title = id === "favorites" ? "Favorites" : HARNESS_TITLE[id];
        return (
          <button
            key={id}
            type="button"
            role="tab"
            title={title}
            aria-label={title}
            aria-selected={visibleTab === id}
            tabIndex={visibleTab === id ? 0 : -1}
            onClick={() => onSelectTab(id)}
            onKeyDown={(event) => {
              let next: number;
              if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
              else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
              else if (event.key === "Home") next = 0;
              else if (event.key === "End") next = tabs.length - 1;
              else return;
              event.preventDefault();
              onSelectTab(tabs[next]);
              event.currentTarget.parentElement
                ?.querySelectorAll<HTMLButtonElement>("button")
                [next]?.focus({ preventScroll: true });
            }}
            className={`flex h-8 w-full min-w-0 items-center justify-center rounded-lg transition-colors ${visibleTab === id ? "bg-selection-emphasis text-content" : "text-content/40 hover:text-content hover:bg-selection-hover"}`}
          >
            {id === "favorites" ? (
              <Star className="size-4" fill={visibleTab === id ? "currentColor" : "none"} />
            ) : (
              <HarnessIcon harness={id} className="size-4" />
            )}
          </button>
        );
      })}
    </nav>
  );
}

/**
 * Topic: visible-but-disabled picker models
 * Searchable model list for the quick composer, forwarding per-model disabled status to each option row.
 */
function QuickModelListSection(props: {
  searchRef: React.RefObject<HTMLInputElement | null>;
  listRef: React.RefObject<HTMLDivElement | null>;
  listId: string;
  query: string;
  visibleTab: ModelPickerTab;
  models: AgentModel[];
  active: number;
  selectedModelId: string;
  favorites: string[];
  disabledFor: (item: AgentModel) => ModelDisabledReason | null;
  onQueryChange: (q: string) => void;
  onSetActive: React.Dispatch<React.SetStateAction<number>>;
  onPick: (item: AgentModel) => void;
  onToggleFavorite: (id: string) => void;
}) {
  const { listId, models, active, favorites } = props;
  return (
    <>
      <label className="flex h-10 shrink-0 items-center gap-2 border-b border-stroke px-4 text-content/40">
        <Search className="size-3.5 shrink-0" />
        <input
          ref={props.searchRef}
          value={props.query}
          onChange={(event) => props.onQueryChange(event.target.value)}
          role="combobox"
          aria-label="Search models"
          aria-controls={listId}
          aria-expanded="true"
          aria-autocomplete="list"
          aria-activedescendant={models[active] ? `${listId}-${active}` : undefined}
          placeholder="Search models…"
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-[13px] text-content outline-none placeholder:text-content/35"
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (models.length) {
                const step = event.key === "ArrowDown" ? 1 : -1;
                props.onSetActive((index) => (index + step + models.length) % models.length);
              }
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (models[active]) props.onPick(models[active]);
            }
          }}
        />
      </label>
      <div
        ref={props.listRef}
        id={listId}
        role="listbox"
        aria-label="Models"
        className="h-60 min-h-0 overflow-y-auto overscroll-none p-2"
      >
        {models.length ? (
          models.map((item, index) => (
            <QuickModelOptionRow
              key={`${item.harness}:${item.id}`}
              item={item}
              index={index}
              listId={listId}
              active={active === index}
              selected={item.id === props.selectedModelId}
              showHarness={props.visibleTab === "favorites"}
              isFavorite={favorites.includes(item.id)}
              disabledReason={props.disabledFor(item)}
              onHover={() => props.onSetActive(index)}
              onPick={() => props.onPick(item)}
              onToggleFavorite={() => props.onToggleFavorite(item.id)}
            />
          ))
        ) : (
          <p className="px-2 py-6 text-center text-[12px] text-content/45">
            {props.query ? "No matching models" : props.visibleTab === "favorites" ? "No favorite models" : "Loading models…"}
          </p>
        )}
      </div>
    </>
  );
}

/**
 * Topic: visible-but-disabled picker models
 * Single model row in the quick composer, kept visible with its reason badge and tooltip when unavailable.
 */
function QuickModelOptionRow(props: {
  item: AgentModel;
  index: number;
  listId: string;
  active: boolean;
  selected: boolean;
  showHarness: boolean;
  isFavorite: boolean;
  disabledReason: ModelDisabledReason | null;
  onHover: () => void;
  onPick: () => void;
  onToggleFavorite: () => void;
}) {
  const { item, index, listId, active, selected, showHarness, isFavorite, disabledReason } = props;
  const enabled = disabledReason === null;
  return (
    <div
      data-index={index}
      className={`flex h-8 items-center rounded-lg ${active ? "bg-selection-emphasis" : "hover:bg-selection-hover"}`}
      onMouseEnter={props.onHover}
    >
      <button
        id={`${listId}-${index}`}
        type="button"
        role="option"
        aria-selected={selected}
        disabled={!enabled}
        title={disabledReason ? `${disabledReason.badge}: ${disabledReason.detail}` : undefined}
        onMouseDown={(event) => event.preventDefault()}
        onClick={props.onPick}
        className="flex min-w-0 flex-1 items-center gap-2 px-2 text-left text-[13px] text-content disabled:cursor-not-allowed disabled:opacity-35"
      >
        {showHarness ? <HarnessIcon harness={item.harness} model={item.id} className="size-3.5 shrink-0" /> : null}
        <span className="truncate">{item.name}</span>
        {disabledReason ? (
          <span className="ml-auto shrink-0 rounded bg-content/10 px-1.5 py-0.5 text-[10px] font-medium text-content/70">
            {disabledReason.badge}
          </span>
        ) : item.provider ? (
          <span className="ml-auto truncate text-[11px] text-content/40">{item.provider.name}</span>
        ) : null}
        {selected ? <Check className="ml-auto size-3.5 shrink-0 text-accent" /> : null}
      </button>
      <button
        type="button"
        title={isFavorite ? "Remove from favorites" : "Add to favorites"}
        aria-label={`${isFavorite ? "Remove" : "Add"} ${item.name} ${isFavorite ? "from" : "to"} favorites`}
        onClick={props.onToggleFavorite}
        className="grid size-8 shrink-0 place-items-center text-content/35 hover:text-content"
      >
        <Star className="size-3.5" fill={isFavorite ? "currentColor" : "none"} />
      </button>
    </div>
  );
}

function QuickEffortFooter({
  cfg,
  onChangeSetting,
  onReset,
}: {
  cfg: ReturnType<typeof resolveQuickEffortAndFast>;
  onChangeSetting: (id: string, value: string) => void;
  onReset: () => void;
}) {
  const effort = cfg.effort!;
  const span = Math.max(1, effort.options.length - 1);
  return (
    <div className="shrink-0 border-t border-stroke px-4 pb-3 pt-2">
      <div className="mb-1 grid grid-cols-[28px_1fr_28px] items-center">
        {cfg.canToggleFast && cfg.fast && cfg.fastOn != null && cfg.fastOff != null ? (
          <button
            type="button"
            aria-label="Fast mode"
            aria-pressed={cfg.fastEnabled}
            title={cfg.fastEnabled ? "Turn off fast mode" : "Turn on fast mode"}
            onClick={() => onChangeSetting(cfg.fast!.id, cfg.fastEnabled ? cfg.fastOff! : cfg.fastOn!)}
            className={`grid size-7 place-items-center rounded-md transition-colors ${cfg.fastEnabled ? "bg-amber-400/20 text-amber-400 hover:bg-amber-400/30" : "text-content/40 hover:bg-selection-hover hover:text-content"}`}
          >
            <Zap className="size-4" fill={cfg.fastEnabled ? "currentColor" : "none"} />
          </button>
        ) : (
          <span />
        )}
        <span className="text-center text-[13px] font-medium text-accent">{effort.options[cfg.effortIndex]?.label}</span>
        <button
          type="button"
          aria-label="Reset to saved defaults"
          title="Reset to saved defaults"
          onClick={onReset}
          className="grid size-7 place-items-center rounded-md text-content/40 hover:bg-selection-hover hover:text-content"
        >
          <RotateCcw className="size-4" />
        </button>
      </div>
      <div className="relative h-6">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-1/2 h-3 -translate-y-1/2 rounded-full"
          style={{
            background: `linear-gradient(to right, var(--color-accent) ${(cfg.effortIndex / span) * 100}%, color-mix(in srgb, var(--color-content) 15%, transparent) 0%)`,
          }}
        />
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-2.5 top-1/2">
          {effort.options.map((option, index) => (
            <span
              key={option.value}
              className={`absolute size-1 -translate-x-1/2 -translate-y-1/2 rounded-full ${index <= cfg.effortIndex ? "bg-white/45" : "bg-content/25"}`}
              style={{ left: `${(index / span) * 100}%` }}
            />
          ))}
        </div>
        <input
          type="range"
          aria-label={effort.label}
          min={0}
          max={effort.options.length - 1}
          step={1}
          value={cfg.effortIndex}
          aria-valuetext={effort.options[cfg.effortIndex]?.label}
          onChange={(event) => onChangeSetting(effort.id, effort.options[Number(event.target.value)].value)}
          className="quick-reasoning-slider relative z-10 block h-6 w-full"
        />
      </div>
    </div>
  );
}
