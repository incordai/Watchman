// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  Check,
  ChevronDown,
  ChevronRight,
  Gauge,
  Search,
  Star,
  Zap,
} from "../../../shared/ui/icons";
import {
  Fragment,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from "react";
import {
  CATALOG_MAX_AGE_MS,
  coerceModelPickerTab,
  findModel,
  getModelSnapshot,
  getPickerVisibilitySnapshot,
  isEffortSettingId,
  loadFavoriteModels,
  loadRecentModelChoices,
  modelsFor,
  resolveModel,
  saveFavoriteModels,
  showProviderInModelPicker,
  subscribeModels,
  subscribePickerVisibility,
  type AgentModel,
  type ModelPickerTab,
  type ModelSetting,
} from "../model/models";
import {
  isProviderHidden,
  projectProvidersRevision,
  subscribeProjectProviders,
} from "../model/projectProviders";
import {
  harnessUnavailableHint,
  hasProbedHarnessAvailability,
  isHarnessAvailable,
  probeHarnessAvailability,
  subscribeHarnessAvailability,
  getHarnessAvailabilitySnapshot,
} from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import {
  apiCompanyDisabledReason,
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
  DEFAULT_PROVIDER_ACCOUNT_ID,
  providerAccountLabel,
  providerAccounts,
  selectedProviderAccountId,
  selectProviderAccount,
  subscribeProviderAccounts,
  supportsProviderAccounts,
  type ProviderAccountProvider,
} from "../../providers/model/providerAccounts";
import {
  HARNESSES,
  HARNESS_TITLE,
  selectableHarnesses,
  type HarnessId,
} from "../model/session";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { LAYER } from "../../../shared/lib/layers";
import { ApiCompanyIcon, apiRouteOf, HarnessIcon } from "./HarnessIcon";
import { ModelFlyoutAccountBar } from "./ModelFlyoutAccountBar";
import { Popover } from "../../../shared/ui/Popover";
import { MOD } from "../../../platform/tauri/platform";
import { keybindingPressed } from "../../settings/model/settings";
import "./ModelPicker.css";

type Props = {
  harness: HarnessId;
  model: string;
  values: Record<string, string>;
  project?: string;
  providerAccountId?: string;
  onProviderAccountChange?: (
    provider: ProviderAccountProvider,
    accountId: string,
  ) => void;
  hideSettings?: boolean;
  allowedHarnesses?: readonly HarnessId[];
  harnessAvailable?: (id: HarnessId) => boolean;
  hotkeys?: boolean;
  onChange: (harness: HarnessId, model: string) => void;
  onSettingsChange: (settings: Record<string, string>) => void;
  onClose?: () => void;
};

type MenuEntry = { kind: "setting"; setting: ModelSetting } | { kind: "model" };
type Submenu = { kind: "setting"; setting: ModelSetting } | { kind: "models" };
type RecentMenu = { models: AgentModel[] };
type ModelGroup = {
  id: string;
  name?: string;
  models: Array<{ item: AgentModel; index: number }>;
};

const MENU_WIDTH = 250;
const MODEL_MENU_WIDTH = 310;
const SETTING_MENU_WIDTH = 210;
const SUBMENU_OVERLAP = -4;
const SELF = "[data-model-picker]";

const PROVIDER_TAB_SIZE = 32;
const PROVIDER_TAB_GAP = 4;
const PROVIDER_RAIL_PADDING = 12;
const MODEL_MENU_HEIGHT =
  (HARNESSES.length + 1) * PROVIDER_TAB_SIZE +
  HARNESSES.length * PROVIDER_TAB_GAP +
  PROVIDER_RAIL_PADDING;
const MODEL_MENU_FRAME_HEIGHT = MODEL_MENU_HEIGHT + 2;

const SETTING_ORDER = [
  "fast",
  "effort",
  "reasoning",
  "reasoningEffort",
  "serviceTier",
  "thinking",
  "variant",
  "agent",
  "context",
];

const PILL_ORDER = [
  "effort",
  "reasoning",
  "reasoningEffort",
  "variant",
  "fast",
  "thinking",
  "serviceTier",
  "context",
];

function isEffortSetting(setting: ModelSetting): boolean {
  return isEffortSettingId(setting.id);
}

function effortTileTone(
  harness: HarnessId,
  setting: ModelSetting,
  value: string,
): "ultra" | "max" | undefined {
  if (harness !== "codex" || !isEffortSetting(setting)) return undefined;
  const normalized = value.toLowerCase();
  return normalized === "ultra" ? "ultra" : normalized === "max" ? "max" : undefined;
}

const EFFORT_TILE_COLUMNS = 32;
const EFFORT_TILE_ROWS = 5;

function EffortTileShimmer() {
  return (
    <span className="codex-effort-tiles" aria-hidden="true">
      {Array.from({ length: EFFORT_TILE_COLUMNS * EFFORT_TILE_ROWS }, (_, index) => {
        const column = index % EFFORT_TILE_COLUMNS;
        const row = Math.floor(index / EFFORT_TILE_COLUMNS);
        const centerColumn = (EFFORT_TILE_COLUMNS - 1) / 2;
        const centerRow = (EFFORT_TILE_ROWS - 1) / 2;
        const distance = Math.hypot(
          (column - centerColumn) / centerColumn,
          (row - centerRow) / centerRow,
        );
        const filled = (index * 73 + index * index * 19 + 23) % 101 < 65;
        return (
          <span
            key={index}
            className={`codex-effort-tile${filled ? " codex-effort-tile--filled" : ""}`}
            style={{ "--tile-distance": distance } as CSSProperties}
          />
        );
      })}
    </span>
  );
}

function effortSetting(model: AgentModel): ModelSetting | undefined {
  return model.settings?.find(
    (setting) => setting.kind === "select" && isEffortSetting(setting),
  );
}

function menuVisibleSettings(model: AgentModel): ModelSetting[] {
  return (model.settings ?? []).filter(
    (setting) => !(model.harness === "opencode" && setting.id === "agent"),
  );
}

function pickerSettings(model: AgentModel): ModelSetting[] {
  return [...menuVisibleSettings(model)].sort((a, b) => {
    const ai = SETTING_ORDER.indexOf(a.id);
    const bi = SETTING_ORDER.indexOf(b.id);
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
  });
}

function pillSettings(model: AgentModel): ModelSetting[] {
  return [...menuVisibleSettings(model)].sort((a, b) => {
    const ai = PILL_ORDER.indexOf(a.id);
    const bi = PILL_ORDER.indexOf(b.id);
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
  });
}

function settingLabel(setting: ModelSetting): string {
  return setting.kind === "select" && isEffortSetting(setting) ? "Effort" : setting.label;
}

function settingValue(setting: ModelSetting, values: Record<string, string>): string {
  return values[setting.id] ?? setting.value;
}

function settingValueLabel(setting: ModelSetting, values: Record<string, string>): string {
  const value = settingValue(setting, values);
  return setting.options.find((option) => option.value === value)?.label ?? value;
}

function recentMenuModels(current: AgentModel): AgentModel[] {
  const models = loadRecentModelChoices().flatMap((choice) => {
    const item = findModel(choice.model);
    return item?.harness === choice.harness ? [item] : [];
  });
  if (!models.some((item) => item.id === current.id)) models.push(current);
  return models.slice(0, 6);
}

function groupsByProvider(tab: ModelPickerTab, models: AgentModel[]): boolean {
  return tab !== "favorites" && models.some((item) => item.provider);
}

function modelProvider(item: AgentModel): { id: string; name: string } {
  return item.provider ?? { id: item.harness, name: HARNESS_TITLE[item.harness] };
}

function inProviderOrder(tab: ModelPickerTab, models: AgentModel[]): AgentModel[] {
  if (!groupsByProvider(tab, models)) return models;
  const groups = new Map<string, AgentModel[]>();
  for (const item of models) {
    const id = modelProvider(item).id;
    const group = groups.get(id);
    if (group) group.push(item);
    else groups.set(id, [item]);
  }
  return [...groups.values()].flat();
}

function modelGroups(tab: ModelPickerTab, models: AgentModel[]): ModelGroup[] {
  if (!groupsByProvider(tab, models)) {
    return [{ id: "models", models: models.map((item, index) => ({ item, index })) }];
  }
  const groups = new Map<string, ModelGroup>();
  models.forEach((item, index) => {
    const provider = modelProvider(item);
    let group = groups.get(provider.id);
    if (!group) {
      group = { id: provider.id, name: provider.name, models: [] };
      groups.set(provider.id, group);
    }
    group.models.push({ item, index });
  });
  return [...groups.values()];
}

/**
 * Topic: visible-but-disabled picker models
 * Subscribes ModelPicker to catalog, availability, visibility, project provider, rate-limit, API credit, and CLI standing stores.
 */
function useModelPickerSubscriptions() {
  const catalogVersion = useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  const availabilityVersion = useSyncExternalStore(
    subscribeHarnessAvailability,
    getHarnessAvailabilitySnapshot,
    getHarnessAvailabilitySnapshot,
  );
  const visibilityVersion = useSyncExternalStore(
    subscribePickerVisibility,
    getPickerVisibilitySnapshot,
    getPickerVisibilitySnapshot,
  );
  const projectVersion = useSyncExternalStore(
    subscribeProjectProviders,
    projectProvidersRevision,
    projectProvidersRevision,
  );
  const rateLimits = useSyncExternalStore(subscribeRateLimits, getAllRateLimits, getAllRateLimits);
  const creditsVersion = useSyncExternalStore(subscribeCredits, getCreditsRevision, getCreditsRevision);
  const standingVersion = useSyncExternalStore(subscribeStanding, getStandingRevision, getStandingRevision);
  const [accountsVersion, setAccountsVersion] = useState(0);
  useEffect(() => subscribeProviderAccounts(() => setAccountsVersion((v) => v + 1)), []);
  void rateLimits;
  void creditsVersion;
  void standingVersion;
  return { catalogVersion, availabilityVersion, visibilityVersion, projectVersion, accountsVersion };
}

function filterVisiblePickerModels(
  visibleTab: ModelPickerTab,
  favorites: string[],
  pickerHarnesses: HarnessId[],
  query: string,
): AgentModel[] {
  const needle = query.trim().toLowerCase();
  const pool =
    visibleTab === "favorites"
      ? favorites
          .map((id) => findModel(id))
          .filter((item): item is AgentModel => item != null && pickerHarnesses.includes(item.harness))
      : modelsFor(visibleTab);
  const matches = needle
    ? pool.filter((item) =>
        `${item.name} ${HARNESS_TITLE[item.harness]} ${item.provider?.name ?? ""} ${item.provider?.id ?? ""}`
          .toLowerCase()
          .includes(needle),
      )
    : pool;
  return inProviderOrder(visibleTab, matches);
}

function inBlockingPickerUi(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest(".watchman-terminal")) return true;
  return Boolean(
    target.closest(
      "[data-file-picker], [data-branch-picker], [data-skill-picker], [data-mention-picker], [data-access-picker], [data-model-control]",
    ),
  );
}

function useModelPickerHotkeys(
  hotkeys: boolean,
  openRef: MutableRefObject<boolean>,
  toggleFromHotkey: () => void,
  dismiss: (restore: boolean) => void,
) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const mod = event.metaKey || event.ctrlKey;
      const defaultSwitch =
        mod && !event.altKey && !event.shiftKey && (event.key === "." || event.code === "Period");
      if (hotkeys && keybindingPressed("App: Switch Model", event, defaultSwitch)) {
        if (!openRef.current && inBlockingPickerUi(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        toggleFromHotkey();
        return;
      }
      if (!openRef.current || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dismiss(true);
    };

    const onMenu = () => {
      if (!hotkeys || inBlockingPickerUi(document.activeElement)) return;
      toggleFromHotkey();
    };

    window.addEventListener("keydown", onKey, true);
    window.addEventListener("open_model_picker", onMenu);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("open_model_picker", onMenu);
    };
  }, [hotkeys]);
}

function useRecentModelsKeyNav(
  recentMenu: RecentMenu | null,
  recentActive: number,
  setRecentActive: (updater: (index: number) => number) => void,
  pickModel: (item: AgentModel) => void,
) {
  useEffect(() => {
    if (!recentMenu) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        const direction = event.key === "ArrowDown" ? 1 : -1;
        setRecentActive(
          (index) => (index + direction + recentMenu.models.length) % recentMenu.models.length,
        );
        return;
      }
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      const item = recentMenu.models[recentActive];
      if (item) pickModel(item);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recentActive, recentMenu]);
}

/**
 * Topic: visible-but-disabled picker models
 * Refreshes CLI availability, free API credit endpoints, and harness catalogs when the picker opens.
 */
function useModelPickerOpenSync(opts: {
  open: boolean;
  current: AgentModel;
  hideSettings: boolean;
  pickerHarnesses: HarnessId[];
  tab: ModelPickerTab;
  visibleTab: ModelPickerTab;
  submenu: Submenu | null;
  entriesLength: number;
  query: string;
  visibleModels: AgentModel[];
  values: Record<string, string>;
  setTab: (next: ModelPickerTab) => void;
  setActive: (next: number | ((index: number) => number)) => void;
  setSubmenu: (next: Submenu | null) => void;
  setQuery: (next: string) => void;
  setFavorites: (next: string[]) => void;
  setActiveModel: (next: number) => void;
  setActiveSetting: (next: number) => void;
}) {
  const {
    open, current, hideSettings, pickerHarnesses, tab, visibleTab, submenu,
    entriesLength, query, visibleModels, values,
    setTab, setActive, setSubmenu, setQuery, setFavorites, setActiveModel, setActiveSetting,
  } = opts;

  useEffect(() => {
    if (!open) return;
    void probeHarnessAvailability();
    void refreshApiCredits();
    void refreshIncordCredits();
    void refreshHarnessCatalogs([current.harness], { maxAgeMs: CATALOG_MAX_AGE_MS });
    setTab(coerceModelPickerTab(current.harness, (id) => pickerHarnesses.includes(id)));
    setActive(0);
    setSubmenu(hideSettings ? { kind: "models" } : null);
    setQuery("");
    setFavorites(loadFavoriteModels());
  }, [open, current.harness, hideSettings]);

  useEffect(() => {
    if (visibleTab !== tab) setTab(visibleTab);
  }, [tab, visibleTab]);

  useEffect(() => {
    if (!open || submenu?.kind !== "models" || visibleTab === "favorites") return;
    void refreshHarnessCatalogs([visibleTab], { maxAgeMs: CATALOG_MAX_AGE_MS });
  }, [open, submenu?.kind, visibleTab]);

  useEffect(() => {
    if (!open) return;
    setActive((index) => Math.min(index, Math.max(0, entriesLength - 1)));
  }, [entriesLength, open]);

  useEffect(() => {
    if (!open || submenu?.kind !== "models") return;
    const index = visibleModels.findIndex((item) => item.id === current.id);
    setActiveModel(index >= 0 ? index : 0);
  }, [open, submenu?.kind, query, visibleModels, current.id]);

  useEffect(() => {
    if (submenu?.kind !== "setting") return;
    const value = settingValue(submenu.setting, values);
    const index = submenu.setting.options.findIndex((option) => option.value === value);
    setActiveSetting(index >= 0 ? index : 0);
  }, [submenu, values]);
}

type ModelMenuKeyCtx = {
  submenu: Submenu | null;
  entries: MenuEntry[];
  active: number;
  activeModel: number;
  activeSetting: number;
  visibleModels: AgentModel[];
  values: Record<string, string>;
  setActiveModel: (updater: (index: number) => number) => void;
  setActiveSetting: (updater: (index: number) => number) => void;
  setSubmenu: (next: Submenu | null) => void;
  moveEntry: (direction: 1 | -1) => void;
  showEntrySubmenu: (entry: MenuEntry) => void;
  pickModel: (item: AgentModel) => void;
  pickSetting: (setting: ModelSetting, value: string) => void;
  setSetting: (setting: ModelSetting, value: string) => void;
};

function handleModelMenuVerticalKey(direction: 1 | -1, ctx: ModelMenuKeyCtx) {
  if (ctx.submenu?.kind === "models") {
    ctx.setActiveModel((index) =>
      Math.max(0, Math.min(ctx.visibleModels.length - 1, index + direction)),
    );
  } else if (ctx.submenu?.kind === "setting") {
    const maxIndex = ctx.submenu.setting.options.length - 1;
    ctx.setActiveSetting((index) => Math.max(0, Math.min(maxIndex, index + direction)));
  } else {
    ctx.moveEntry(direction);
  }
}

function handleModelMenuEnterKey(ctx: ModelMenuKeyCtx) {
  if (ctx.submenu?.kind === "models") {
    const item = ctx.visibleModels[ctx.activeModel];
    if (item) ctx.pickModel(item);
    return;
  }
  if (ctx.submenu?.kind === "setting") {
    const option = ctx.submenu.setting.options[ctx.activeSetting];
    if (option) ctx.pickSetting(ctx.submenu.setting, option.value);
    return;
  }
  const entry = ctx.entries[ctx.active];
  if (!entry) return;
  if (entry.kind === "model" || entry.setting.kind === "select") {
    ctx.showEntrySubmenu(entry);
    return;
  }
  const value = settingValue(entry.setting, ctx.values);
  ctx.setSetting(entry.setting, value === "true" ? "false" : "true");
}

function handleModelMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>, ctx: ModelMenuKeyCtx) {
  if (event.target instanceof HTMLInputElement) return;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    handleModelMenuVerticalKey(event.key === "ArrowDown" ? 1 : -1, ctx);
    return;
  }
  if (event.key === "ArrowRight") {
    event.preventDefault();
    const entry = ctx.entries[ctx.active];
    if (entry) ctx.showEntrySubmenu(entry);
    return;
  }
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    ctx.setSubmenu(null);
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    handleModelMenuEnterKey(ctx);
  }
}

function ModelPickerTriggerButton({
  buttonRef,
  current,
  values,
  accountLabel,
  hideSettings,
  open,
  recentOpen,
  onOpenRecent,
  onToggle,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>;
  current: AgentModel;
  values: Record<string, string>;
  accountLabel?: string;
  hideSettings: boolean;
  open: boolean;
  recentOpen: boolean;
  onOpenRecent: () => void;
  onToggle: () => void;
}) {
  const triggerEffortSetting = hideSettings ? undefined : effortSetting(current);
  const triggerEffortLabel = triggerEffortSetting
    ? settingValueLabel(triggerEffortSetting, values)
    : undefined;
  const triggerModelName =
    current.harness === "claude" ? current.name.replace(/^Claude /, "") : current.name;
  const triggerTitle = [
    HARNESS_TITLE[current.harness],
    accountLabel,
    current.provider?.name,
    current.name,
    triggerEffortLabel,
  ]
    .filter(Boolean)
    .join(" · ");
  const ariaLabel = `${HARNESS_TITLE[current.harness]}${
    current.provider ? `, ${current.provider.name},` : ""
  } ${current.name}${triggerEffortLabel ? `, effort ${triggerEffortLabel}` : ""}`;

  return (
    <button
      ref={buttonRef}
      type="button"
      data-phone-pill
      title={`${triggerTitle} · Recent models: right-click or ${MOD}.`}
      aria-label={ariaLabel}
      aria-keyshortcuts={`${MOD}.`}
      aria-expanded={open || recentOpen}
      aria-haspopup={hideSettings ? "dialog" : "menu"}
      onMouseDown={(event) => event.preventDefault()}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onOpenRecent();
      }}
      onClick={onToggle}
      className={`flex h-6.5 max-w-44 items-center gap-1 rounded-md px-1.5 ${
        open ? "bg-selection text-content" : "bg-selection text-content hover:bg-selection-hover"
      }`}
    >
      <HarnessIcon harness={current.harness} model={current.id} className="size-4 shrink-0" />
      <span data-phone-pill-label className="min-w-0 truncate text-[11px]">{triggerModelName}</span>
      {triggerEffortLabel ? (
        <span data-phone-pill-label className="shrink-0 text-[11px] text-content/50">{triggerEffortLabel}</span>
      ) : null}
      <span data-phone-pill-chevron className="inline-flex shrink-0 items-center">
        <ChevronDown
          className={`size-3 shrink-0 text-content/50 ${open ? "rotate-180" : ""}`}
          strokeWidth={1.75}
        />
      </span>
    </button>
  );
}

function ModelMenuEntryButton({
  entry,
  index,
  highlighted,
  showSubmenu,
  current,
  values,
  setActiveRow,
  onHover,
  onShowSubmenu,
  onToggleSetting,
}: {
  entry: MenuEntry;
  index: number;
  highlighted: boolean;
  showSubmenu: boolean;
  current: AgentModel;
  values: Record<string, string>;
  setActiveRow: (el: HTMLButtonElement | null) => void;
  onHover: () => void;
  onShowSubmenu: () => void;
  onToggleSetting: (setting: ModelSetting, nextValue: string) => void;
}) {
  const rowClass = `flex h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] ${
    highlighted ? "bg-selection text-content" : "text-content hover:bg-content/5"
  }`;
  if (entry.kind === "model") {
    return (
      <button
        ref={highlighted ? setActiveRow : undefined}
        data-model-control-index={index}
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={highlighted && showSubmenu}
        onMouseDown={(event) => event.preventDefault()}
        onMouseEnter={onHover}
        onClick={onShowSubmenu}
        className={rowClass}
      >
        <span className="min-w-0 flex-1">Model</span>
        <span className="flex min-w-0 max-w-36 items-center gap-1 text-content/55">
          <HarnessIcon harness={current.harness} model={current.id} className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">{current.name}</span>
        </span>
        <ChevronRight className="size-3.5 shrink-0 text-content/45" strokeWidth={1.75} />
      </button>
    );
  }

  const setting = entry.setting;
  const value = settingValue(setting, values);
  const isToggle = setting.kind === "toggle";
  const checked = value === "true";
  return (
    <button
      ref={highlighted ? setActiveRow : undefined}
      data-model-control-index={index}
      type="button"
      role={isToggle ? "menuitemcheckbox" : "menuitem"}
      aria-checked={isToggle ? checked : undefined}
      aria-haspopup={isToggle ? undefined : "menu"}
      aria-expanded={!isToggle && highlighted ? showSubmenu : undefined}
      title={setting.description}
      onMouseDown={(event) => event.preventDefault()}
      onMouseEnter={onHover}
      onClick={() => (isToggle ? onToggleSetting(setting, checked ? "false" : "true") : onShowSubmenu())}
      className={rowClass}
    >
      <span className="min-w-0 flex-1">{settingLabel(setting)}</span>
      {isToggle ? (
        <span
          aria-hidden="true"
          className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${
            checked ? "bg-content/35" : "bg-content/15"
          }`}
        >
          <span
            className={`absolute top-0.5 size-4 rounded-full bg-content shadow-sm transition-transform ${
              checked ? "translate-x-4.5" : "translate-x-0.5"
            }`}
          />
        </span>
      ) : (
        <>
          <span className="min-w-0 max-w-28 truncate text-content/55">
            {settingValueLabel(setting, values)}
          </span>
          <ChevronRight className="size-3.5 shrink-0 text-content/45" strokeWidth={1.75} />
        </>
      )}
    </button>
  );
}

function SettingOptionsSubmenu({
  anchor,
  setting,
  values,
  activeSetting,
  harness,
  onKeepOpen,
  onActiveSetting,
  onPickSetting,
}: {
  anchor: HTMLButtonElement;
  setting: ModelSetting;
  values: Record<string, string>;
  activeSetting: number;
  harness: HarnessId;
  onKeepOpen: () => void;
  onActiveSetting: (index: number) => void;
  onPickSetting: (setting: ModelSetting, value: string) => void;
}) {
  return (
    <Popover
      anchor={anchor}
      side="right"
      gap={SUBMENU_OVERLAP}
      width={SETTING_MENU_WIDTH}
      layer={LAYER.submenu}
      role="menu"
      aria-label={settingLabel(setting)}
      onMouseEnter={onKeepOpen}
      data-model-picker
      className="p-1 font-sans"
    >
      {setting.options.map((option, index) => {
        const selected = option.value === settingValue(setting, values);
        const highlighted = index === activeSetting;
        const tileTone = effortTileTone(harness, setting, option.value);
        return (
          <button
            key={option.value}
            type="button"
            role="menuitemradio"
            aria-checked={selected}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => onActiveSetting(index)}
            onClick={() => onPickSetting(setting, option.value)}
            className={`flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] ${
              highlighted ? "bg-selection text-content" : "text-content hover:bg-content/5"
            } ${tileTone ? "codex-effort-option" : ""}`}
            data-effort-tone={tileTone}
          >
            {tileTone ? <EffortTileShimmer /> : null}
            <span className="min-w-0 flex-1 truncate">{option.label}</span>
            {selected ? <Check className="size-3.5 shrink-0 text-content/50" strokeWidth={2} /> : null}
          </button>
        );
      })}
    </Popover>
  );
}

/**
 * Topic: visible-but-disabled picker models
 * Popover listing recently used models with disabled badges and tooltips when a CLI or API route is unavailable.
 */
function RecentModelsPopover({
  anchor,
  recentMenu,
  recentMenuId,
  recentActive,
  currentId,
  harnessAvailable,
  accountIdFor,
  onDismiss,
  onActive,
  onPick,
}: {
  anchor: RefObject<HTMLButtonElement | null>;
  recentMenu: RecentMenu;
  recentMenuId: string;
  recentActive: number;
  currentId: string;
  harnessAvailable: (id: HarnessId) => boolean;
  accountIdFor: (harness: HarnessId) => string;
  onDismiss: () => void;
  onActive: (index: number) => void;
  onPick: (item: AgentModel) => void;
}) {
  return (
    <Popover
      anchor={anchor}
      side="top"
      width={MENU_WIDTH}
      autoFocus
      onDismiss={onDismiss}
      role="menu"
      aria-label="Recently used models"
      aria-activedescendant={`${recentMenuId}-${recentActive}`}
      tabIndex={-1}
      onContextMenu={(event) => event.preventDefault()}
      data-model-picker
      className="p-1 font-sans"
    >
      {recentMenu.models.map((item, index) => {
        const selected = item.id === currentId;
        const highlighted = index === recentActive;
        const disabledReason = modelDisabledReason(
          item,
          harnessAvailable,
          accountIdFor(item.harness),
        );
        const disabled = Boolean(disabledReason);
        return (
          <button
            key={item.id}
            id={`${recentMenuId}-${index}`}
            type="button"
            role="menuitemradio"
            aria-checked={selected}
            disabled={disabled}
            title={disabledReason ? `${disabledReason.badge}: ${disabledReason.detail}` : undefined}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => onActive(index)}
            onClick={() => onPick(item)}
            className={`flex h-10 w-full items-center gap-2 rounded-lg px-2 text-left disabled:cursor-not-allowed ${
              disabled
                ? "text-content/30"
                : highlighted
                  ? "bg-selection text-content"
                  : "text-content hover:bg-content/5"
            }`}
          >
            <HarnessIcon harness={item.harness} model={item.id} className="size-4 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] leading-4">{item.name}</span>
              <span className="block truncate text-[11px] leading-4 text-content/45">
                {HARNESS_TITLE[item.harness]}
                {item.provider ? ` · ${item.provider.name}` : ""}
              </span>
            </span>
            {disabledReason ? (
              <span className="shrink-0 rounded bg-content/10 px-1.5 py-0.5 text-[10px] font-medium text-content/50">
                {disabledReason.badge}
              </span>
            ) : null}
            {selected ? <Check className="size-3.5 shrink-0 text-content/55" strokeWidth={2} /> : null}
          </button>
        );
      })}
    </Popover>
  );
}

type ModelPickerState = ReturnType<typeof useModelPickerState>;

function ModelAndSettingsMenu({
  anchor,
  state: s,
  showSubmenu,
  values,
  harnessAvailable,
  searchRef,
}: {
  anchor: RefObject<HTMLButtonElement | null>;
  state: ModelPickerState;
  showSubmenu: boolean;
  values: Record<string, string>;
  harnessAvailable: (id: HarnessId) => boolean;
  searchRef: RefObject<HTMLInputElement | null>;
}) {
  return (
    <>
      <Popover
        anchor={anchor}
        side="top"
        width={MENU_WIDTH}
        autoFocus
        dismissOnEscape={false}
        ignore={SELF}
        onDismiss={() => s.dismiss(false)}
        role="menu"
        aria-label="Model and settings"
        tabIndex={-1}
        onKeyDown={(event) =>
          handleModelMenuKeyDown(event, {
            submenu: s.submenu, entries: s.entries, active: s.active,
            activeModel: s.activeModel, activeSetting: s.activeSetting,
            visibleModels: s.visibleModels, values,
            setActiveModel: s.setActiveModel, setActiveSetting: s.setActiveSetting,
            setSubmenu: s.setSubmenu, moveEntry: s.moveEntry,
            showEntrySubmenu: s.showEntrySubmenu, pickModel: s.pickModel,
            pickSetting: s.pickSetting, setSetting: s.setSetting,
          })
        }
        data-model-picker
        className="p-1 font-sans"
      >
        {s.entries.map((entry, index) => (
          <ModelMenuEntryButton
            key={entry.kind === "model" ? "model" : entry.setting.id}
            entry={entry}
            index={index}
            highlighted={index === s.active}
            showSubmenu={showSubmenu}
            current={s.current}
            values={values}
            setActiveRow={s.setActiveRow}
            onHover={() => {
              s.setActive(index);
              s.showEntrySubmenu(entry);
            }}
            onShowSubmenu={() => s.showEntrySubmenu(entry)}
            onToggleSetting={s.setSetting}
          />
        ))}
      </Popover>

      {showSubmenu && s.activeRow && s.submenu?.kind === "setting" ? (
        <SettingOptionsSubmenu
          key={s.submenu.setting.id}
          anchor={s.activeRow}
          setting={s.submenu.setting}
          values={values}
          activeSetting={s.activeSetting}
          harness={s.current.harness}
          onKeepOpen={() => s.setSubmenu(s.submenu)}
          onActiveSetting={s.setActiveSetting}
          onPickSetting={s.pickSetting}
        />
      ) : null}

      {showSubmenu && s.activeRow && s.submenu?.kind === "models" ? (
        <ModelFlyout
          anchor={s.activeRow}
          autoFocusSearch
          harnesses={s.pickerHarnesses}
          harnessAvailable={harnessAvailable}
          tab={s.visibleTab}
          models={s.visibleModels}
          currentHarness={s.current.harness}
          currentId={s.current.id}
          accountIdFor={s.accountIdFor}
          onSelectAccount={s.selectAccountForTab}
          active={s.activeModel}
          query={s.query}
          favorites={s.favorites}
          searchRef={searchRef}
          onQuery={s.setQuery}
          onSelectTab={s.selectTab}
          onActive={s.setActiveModel}
          onPick={s.pickModel}
          onToggleFavorite={s.toggleFavorite}
        />
      ) : null}
    </>
  );
}

function useRecentMenuController(
  currentRef: MutableRefObject<AgentModel | null>,
  onCloseRef: MutableRefObject<(() => void) | undefined>,
  setOpen: (next: boolean) => void,
  setSubmenu: (next: Submenu | null) => void,
) {
  const [recentMenu, setRecentMenu] = useState<RecentMenu | null>(null);
  const [recentActive, setRecentActive] = useState(0);
  const recentOpenRef = useRef(false);
  const lastHotkey = useRef(0);
  recentOpenRef.current = recentMenu != null;

  const openRecentMenu = () => {
    const selected = currentRef.current;
    if (!selected) return;
    const models = recentMenuModels(selected);
    const selectedIndex = models.findIndex((item) => item.id === selected.id);
    setOpen(false);
    setSubmenu(null);
    setRecentActive(selectedIndex >= 0 ? selectedIndex : 0);
    setRecentMenu({ models });
  };

  const toggleFromHotkey = () => {
    const now = performance.now();
    if (now - lastHotkey.current < 80) return;
    lastHotkey.current = now;
    if (recentOpenRef.current) {
      setRecentMenu(null);
      onCloseRef.current?.();
    } else {
      openRecentMenu();
    }
  };

  return { recentMenu, setRecentMenu, recentActive, setRecentActive, openRecentMenu, toggleFromHotkey };
}

function useModelPickerCatalogData({
  harness,
  model,
  project,
  hideSettings,
  allowedHarnesses,
  harnessAvailable,
  tab,
  query,
  favorites,
}: {
  harness: HarnessId;
  model: string;
  project?: string;
  hideSettings: boolean;
  allowedHarnesses?: readonly HarnessId[];
  harnessAvailable: (id: HarnessId) => boolean;
  tab: ModelPickerTab;
  query: string;
  favorites: string[];
}) {
  const subs = useModelPickerSubscriptions();
  const current = resolveModel(harness, model);
  const settings = useMemo(() => {
    void subs.catalogVersion;
    return hideSettings ? [] : pickerSettings(current);
  }, [subs.catalogVersion, current, hideSettings]);
  const entries = useMemo<MenuEntry[]>(
    () => [...settings.map((setting) => ({ kind: "setting" as const, setting })), { kind: "model" as const }],
    [settings],
  );
  const pickerHarnesses = useMemo(() => {
    void subs.availabilityVersion;
    void subs.visibilityVersion;
    void subs.projectVersion;
    return selectableHarnesses(allowedHarnesses).filter(
      (id) =>
        !isProviderHidden(project, id) &&
        showProviderInModelPicker(id, harnessAvailable(id), hasProbedHarnessAvailability()),
    );
  }, [allowedHarnesses, harnessAvailable, subs.availabilityVersion, subs.visibilityVersion, subs.projectVersion, project]);
  const providerKey = pickerHarnesses.join(",");
  const visibleTab = coerceModelPickerTab(tab, (id) => pickerHarnesses.includes(id));
  const visibleModels = useMemo(() => {
    void subs.catalogVersion;
    return filterVisiblePickerModels(visibleTab, favorites, pickerHarnesses, query);
  }, [subs.catalogVersion, favorites, providerKey, query, visibleTab]);
  return { current, entries, pickerHarnesses, visibleTab, visibleModels };
}

/**
 * Topic: visible-but-disabled picker models
 * Central state hook for ModelPicker, guarding `pickModel` with `modelDisabledReason`.
 */
function useModelPickerState(props: Props) {
  const {
    harness, model, values, project, providerAccountId, onProviderAccountChange,
    hideSettings = false, allowedHarnesses,
    harnessAvailable = isHarnessAvailable, hotkeys = false,
    onChange, onSettingsChange, onClose,
  } = props;
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<ModelPickerTab>(harness);
  const [active, setActive] = useState(0);
  const [activeModel, setActiveModel] = useState(0);
  const [activeSetting, setActiveSetting] = useState(0);
  const [submenu, setSubmenu] = useState<Submenu | null>(null);
  const [activeRow, setActiveRow] = useState<HTMLButtonElement | null>(null);
  const [query, setQuery] = useState("");
  const [favorites, setFavorites] = useState(loadFavoriteModels);
  const onCloseRef = useRef(onClose);
  const openRef = useRef(open);
  const currentRef = useRef<AgentModel | null>(null);
  onCloseRef.current = onClose;
  openRef.current = open;

  const recent = useRecentMenuController(currentRef, onCloseRef, setOpen, setSubmenu);
  const catalog = useModelPickerCatalogData({
    harness, model, project, hideSettings, allowedHarnesses, harnessAvailable, tab, query, favorites,
  });
  currentRef.current = catalog.current;

  const accountIdFor = (targetHarness: HarnessId): string => {
    if (!supportsProviderAccounts(targetHarness)) return DEFAULT_PROVIDER_ACCOUNT_ID;
    if (targetHarness === harness && providerAccountId) return providerAccountId;
    return selectedProviderAccountId(targetHarness, project);
  };
  const selectAccountForTab = (
    provider: ProviderAccountProvider,
    accountId: string,
  ) => {
    if (onProviderAccountChange) {
      onProviderAccountChange(provider, accountId);
      if (provider !== harness) {
        selectProviderAccount(provider, project, accountId);
      }
    } else {
      selectProviderAccount(provider, project, accountId);
    }
  };
  const triggerAccountLabel =
    supportsProviderAccounts(catalog.current.harness) &&
    providerAccounts(catalog.current.harness).length > 1
      ? providerAccountLabel(
          catalog.current.harness,
          accountIdFor(catalog.current.harness),
        )
      : undefined;

  const dismiss = (restore: boolean) => {
    setOpen(false);
    recent.setRecentMenu(null);
    setSubmenu(null);
    if (restore) onCloseRef.current?.();
  };
  const setSetting = (setting: ModelSetting, value: string) => onSettingsChange({ ...values, [setting.id]: value });
  const pickModel = (item: AgentModel) => {
    if (modelDisabledReason(item, harnessAvailable, accountIdFor(item.harness)) !== null) return;
    onChange(item.harness, item.id);
    dismiss(true);
  };
  const pickSetting = (setting: ModelSetting, value: string) => {
    setSetting(setting, value);
    dismiss(true);
  };
  const toggleFavorite = (id: string) => {
    setFavorites((previous) => {
      const next = previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id];
      saveFavoriteModels(next);
      return next;
    });
  };
  const selectTab = (next: ModelPickerTab) => {
    setTab(next);
    setQuery("");
    setActiveModel(0);
  };
  const showEntrySubmenu = (entry: MenuEntry) => {
    if (entry.kind === "model") return setSubmenu({ kind: "models" });
    setSubmenu(entry.setting.kind === "select" ? { kind: "setting", setting: entry.setting } : null);
  };
  const moveEntry = (direction: 1 | -1) => {
    setSubmenu(null);
    setActive((index) => (index + direction + catalog.entries.length) % catalog.entries.length);
  };

  useModelPickerOpenSync({
    open, current: catalog.current, hideSettings, pickerHarnesses: catalog.pickerHarnesses,
    tab, visibleTab: catalog.visibleTab, submenu, entriesLength: catalog.entries.length,
    query, visibleModels: catalog.visibleModels, values,
    setTab, setActive, setSubmenu, setQuery, setFavorites, setActiveModel, setActiveSetting,
  });
  useModelPickerHotkeys(hotkeys, openRef, recent.toggleFromHotkey, dismiss);
  useRecentModelsKeyNav(recent.recentMenu, recent.recentActive, recent.setRecentActive, pickModel);

  return {
    open, setOpen, openRef, active, setActive, activeModel, setActiveModel,
    activeSetting, setActiveSetting, submenu, setSubmenu, activeRow, setActiveRow,
    query, setQuery, favorites, recent, ...catalog,
    accountIdFor, selectAccountForTab, triggerAccountLabel,
    dismiss, setSetting, pickModel, pickSetting, toggleFavorite, selectTab, showEntrySubmenu, moveEntry,
  };
}

export function ModelPicker(props: Props) {
  const { values, hideSettings = false, harnessAvailable = isHarnessAvailable } = props;
  const recentMenuId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const s = useModelPickerState(props);
  const showSubmenu =
    s.open && s.submenu != null && s.activeRow != null && s.activeRow.dataset.modelControlIndex === String(s.active);

  return (
    <>
      <ModelPickerTriggerButton
        buttonRef={button}
        current={s.current}
        values={values}
        accountLabel={s.triggerAccountLabel}
        hideSettings={hideSettings}
        open={s.open}
        recentOpen={s.recent.recentMenu != null}
        onOpenRecent={s.recent.openRecentMenu}
        onToggle={() => {
          if (s.openRef.current) s.dismiss(true);
          else {
            s.recent.setRecentMenu(null);
            s.setOpen(true);
          }
        }}
      />
      {s.open && hideSettings ? (
        <ModelFlyout
          anchor={button}
          side="top"
          autoFocusSearch
          onDismiss={(reason) => s.dismiss(reason === "escape")}
          harnesses={s.pickerHarnesses}
          harnessAvailable={harnessAvailable}
          tab={s.visibleTab}
          models={s.visibleModels}
          currentHarness={s.current.harness}
          currentId={s.current.id}
          accountIdFor={s.accountIdFor}
          onSelectAccount={s.selectAccountForTab}
          active={s.activeModel}
          query={s.query}
          favorites={s.favorites}
          searchRef={search}
          onQuery={s.setQuery}
          onSelectTab={s.selectTab}
          onActive={s.setActiveModel}
          onPick={s.pickModel}
          onToggleFavorite={s.toggleFavorite}
        />
      ) : null}
      {s.open && !hideSettings ? (
        <ModelAndSettingsMenu
          anchor={button}
          state={s}
          showSubmenu={showSubmenu}
          values={values}
          harnessAvailable={harnessAvailable}
          searchRef={search}
        />
      ) : null}
      {s.recent.recentMenu ? (
        <RecentModelsPopover
          anchor={button}
          recentMenu={s.recent.recentMenu}
          recentMenuId={recentMenuId}
          recentActive={s.recent.recentActive}
          currentId={s.current.id}
          harnessAvailable={harnessAvailable}
          accountIdFor={s.accountIdFor}
          onDismiss={() => s.recent.setRecentMenu(null)}
          onActive={s.recent.setRecentActive}
          onPick={s.pickModel}
        />
      ) : null}
    </>
  );
}

export function ModelControlPills({
  harness,
  model,
  values,
  onSettingsChange,
  onClose,
}: Pick<Props, "harness" | "model" | "values" | "onSettingsChange" | "onClose">) {
  const catalogVersion = useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  void catalogVersion;
  const current = resolveModel(harness, model);
  const pills = pillSettings(current);
  const effort = pills.find((setting) => setting.kind === "select" && isEffortSetting(setting));
  const groupedSettings = effort
    ? pills.filter((setting) => setting.id === "fast" || setting.id === "serviceTier")
    : [];
  if (pills.length === 0) return null;
  return (
    <>
      {pills.map((setting) => {
        if (groupedSettings.some((grouped) => grouped.id === setting.id)) return null;
        return setting.kind === "toggle" ? (
          <TogglePill
            key={setting.id}
            setting={setting}
            values={values}
            onSettingsChange={onSettingsChange}
          />
        ) : (
          <SelectPill
            key={setting.id}
            setting={setting}
            values={values}
            onSettingsChange={onSettingsChange}
            onClose={onClose}
            harness={harness}
            additionalSettings={setting.id === effort?.id ? groupedSettings : undefined}
          />
        );
      })}
    </>
  );
}

function TogglePill({
  setting,
  values,
  onSettingsChange,
}: {
  setting: ModelSetting;
  values: Record<string, string>;
  onSettingsChange: (settings: Record<string, string>) => void;
}) {
  const on = settingValue(setting, values) === "true";
  return (
    <button
      type="button"
      title={`${setting.label}: ${on ? "On" : "Off"}`}
      aria-label={`${setting.label}: ${on ? "On" : "Off"}`}
      aria-pressed={on}
      data-model-control
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onSettingsChange({ ...values, [setting.id]: on ? "false" : "true" })}
      className="flex h-6.5 max-w-28 items-center gap-1 rounded-md bg-selection px-1.5 text-content hover:bg-selection-hover"
    >
      <span className={`min-w-0 truncate text-[11px] ${on ? "" : "text-content/50"}`}>
        {setting.label}
      </span>
    </button>
  );
}

type SelectPillOptionItem = {
  setting: ModelSetting;
  option: ModelSetting["options"][number];
};

function formatMenuLabelsList(labels: string[]): string {
  if (labels.length < 3) return labels.join(" and ");
  return `${labels.slice(0, -1).join(", ")}, and ${labels[labels.length - 1]}`;
}

function SelectPillPopover({
  anchor,
  menuId,
  menuLabel,
  menuSettings,
  menuOptions,
  grouped,
  active,
  values,
  harness,
  setActive,
  dismiss,
  pick,
}: {
  anchor: RefObject<HTMLButtonElement | null>;
  menuId: string;
  menuLabel: string;
  menuSettings: ModelSetting[];
  menuOptions: SelectPillOptionItem[];
  grouped: boolean;
  active: number;
  values: Record<string, string>;
  harness: HarnessId;
  setActive: (updater: number | ((index: number) => number)) => void;
  dismiss: (restoreFocus: boolean) => void;
  pick: (setting: ModelSetting, value: string) => void;
}) {
  return (
    <Popover
      anchor={anchor}
      side="top"
      width={SETTING_MENU_WIDTH}
      autoFocus
      onDismiss={(reason) => dismiss(reason === "escape")}
      role="menu"
      aria-label={menuLabel}
      aria-activedescendant={`${menuId}-${active}`}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const direction = event.key === "ArrowDown" ? 1 : -1;
          setActive((index) => (index + direction + menuOptions.length) % menuOptions.length);
          return;
        }
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        const item = menuOptions[active];
        if (item) pick(item.setting, item.option.value);
      }}
      data-model-control
      className="p-1 font-sans"
    >
      {menuSettings.map((menuSetting, groupIndex) => (
        <Fragment key={menuSetting.id}>
          {groupIndex > 0 ? <div role="separator" className="my-1 h-px bg-content/10" /> : null}
          <div
            role={grouped ? "group" : undefined}
            aria-label={grouped ? settingLabel(menuSetting) : undefined}
          >
            {grouped ? (
              <div className="px-2.5 pb-1 pt-1 text-[10px] font-medium uppercase tracking-wide text-content/40">
                {settingLabel(menuSetting)}
              </div>
            ) : null}
            {menuSetting.options.map((option) => {
              const index = menuOptions.findIndex(
                (item) => item.setting.id === menuSetting.id && item.option.value === option.value,
              );
              const selected = option.value === settingValue(menuSetting, values);
              const highlighted = index === active;
              const tileTone = effortTileTone(harness, menuSetting, option.value);
              return (
                <button
                  key={option.value}
                  id={`${menuId}-${index}`}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => pick(menuSetting, option.value)}
                  className={`flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] text-content ${
                    highlighted ? "bg-selection" : "hover:bg-content/5"
                  } ${tileTone ? "codex-effort-option" : ""}`}
                  data-effort-tone={tileTone}
                >
                  {tileTone ? <EffortTileShimmer /> : null}
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  {selected ? <Check className="size-3.5 shrink-0 text-content/50" strokeWidth={2} /> : null}
                </button>
              );
            })}
          </div>
        </Fragment>
      ))}
    </Popover>
  );
}

function SelectPill({
  setting,
  values,
  onSettingsChange,
  onClose,
  harness,
  additionalSettings,
}: {
  setting: ModelSetting;
  values: Record<string, string>;
  onSettingsChange: (settings: Record<string, string>) => void;
  onClose?: () => void;
  harness: HarnessId;
  additionalSettings?: ModelSetting[];
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  const value = settingValue(setting, values);
  const valueLabel = settingValueLabel(setting, values);
  const label = settingLabel(setting);
  const menuSettings = [setting, ...(additionalSettings ?? [])];
  const grouped = menuSettings.length > 1;
  const menuOptions = menuSettings.flatMap((menuSetting) =>
    menuSetting.options.map((option) => ({ setting: menuSetting, option })),
  );
  const menuLabel = formatMenuLabelsList(menuSettings.map(settingLabel));
  const dismiss = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) onClose?.();
  };
  const openPicker = () => {
    const selectedIndex = menuOptions.findIndex(
      (item) => item.setting.id === setting.id && item.option.value === value,
    );
    setActive(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  };
  const pick = (pickedSetting: ModelSetting, optionValue: string) => {
    onSettingsChange({ ...values, [pickedSetting.id]: optionValue });
    dismiss(true);
  };

  const hasIcon = isEffortSetting(setting) || setting.id === "serviceTier";

  return (
    <>
      <button
        ref={button}
        type="button"
        data-phone-pill={hasIcon ? "" : undefined}
        title={`${label}: ${valueLabel}`}
        aria-label={`${label}: ${valueLabel}`}
        aria-expanded={open}
        aria-haspopup="menu"
        data-model-control
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => (open ? dismiss(true) : openPicker())}
        className={`flex h-6.5 max-w-28 items-center gap-1 rounded-md px-1.5 ${
          open ? "bg-selection text-content" : "bg-selection text-content hover:bg-selection-hover"
        }`}
      >
        {isEffortSetting(setting) ? (
          <Gauge className="size-3.5 shrink-0" strokeWidth={1.75} />
        ) : setting.id === "serviceTier" ? (
          <Zap className="size-3.5 shrink-0" strokeWidth={1.75} />
        ) : null}
        <span data-phone-pill-label={hasIcon ? "" : undefined} className="min-w-0 truncate text-[11px]">{valueLabel}</span>
        <span data-phone-pill-chevron={hasIcon ? "" : undefined} className="inline-flex shrink-0 items-center">
          <ChevronDown
            className={`size-3 shrink-0 text-content/50 ${open ? "rotate-180" : ""}`}
            strokeWidth={1.75}
          />
        </span>
      </button>

      {open ? (
        <SelectPillPopover
          anchor={button}
          menuId={menuId}
          menuLabel={menuLabel}
          menuSettings={menuSettings}
          menuOptions={menuOptions}
          grouped={grouped}
          active={active}
          values={values}
          harness={harness}
          setActive={setActive}
          dismiss={dismiss}
          pick={pick}
        />
      ) : null}
    </>
  );
}

type CompanyFilterEntry = { route: string; label: string };

function collectApiCompanies(showCompanyIcons: boolean, models: AgentModel[]): CompanyFilterEntry[] {
  if (!showCompanyIcons) return [];
  const seen = new Map<string, CompanyFilterEntry>();
  for (const item of models) {
    const route = apiRouteOf(item.nativeId ?? item.id);
    if (!route || seen.has(route)) continue;
    const rawName = (item.provider?.name ?? route)
      .replace(/\s+free models$/i, "")
      .replace(/\s+API$/i, "")
      .trim();
    seen.set(route, { route, label: rawName || route });
  }
  return [...seen.values()];
}

function emptyModelsHint(
  tab: ModelPickerTab,
  query: string,
  harnessAvailable: (id: HarnessId) => boolean,
): string {
  const emptyQuery = !query.trim();
  if (tab === "favorites" && emptyQuery) return "No favorite models";
  if (tab !== "favorites" && !harnessAvailable(tab)) return harnessUnavailableHint(tab);
  if (tab === "codex" && emptyQuery) return "Loading Codex models…";
  if (tab === "incode" && emptyQuery) return "Asking Incord Code for its agents…";
  return "No matching models";
}

function handleFlyoutSearchKeyDown(
  event: ReactKeyboardEvent<HTMLInputElement>,
  displayedModels: AgentModel[],
  safeActive: number,
  onActive: (index: number) => void,
  onPick: (model: AgentModel) => void,
) {
  if (event.key === "ArrowDown") {
    event.preventDefault();
    event.stopPropagation();
    onActive(Math.min(displayedModels.length - 1, safeActive + 1));
    return;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    event.stopPropagation();
    onActive(Math.max(0, safeActive - 1));
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    event.stopPropagation();
    const item = displayedModels[safeActive];
    if (item) onPick(item);
    return;
  }
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.stopPropagation();
  }
}

function handleFlyoutListKeyDown(
  event: ReactKeyboardEvent<HTMLDivElement>,
  displayedModels: AgentModel[],
  safeActive: number,
  onActive: (index: number) => void,
  onPick: (model: AgentModel) => void,
) {
  if (!(event.target instanceof Element) || !event.target.closest('[role="listbox"]')) return;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const direction = event.key === "ArrowDown" ? 1 : -1;
    onActive(Math.min(displayedModels.length - 1, Math.max(0, safeActive + direction)));
    return;
  }
  if (event.key !== "Enter") return;
  if (event.target instanceof HTMLButtonElement && event.target.getAttribute("role") !== "option") {
    return;
  }
  event.preventDefault();
  const item = displayedModels[safeActive];
  if (item) onPick(item);
}

/**
 * Topic: visible-but-disabled picker models
 * Horizontal API company icon filter bar that dims unavailable routes and surfaces their reason in the tooltip.
 */
function ModelFlyoutCompanyBar({
  companies,
  activeCompany,
  onSelectCompany,
}: {
  companies: CompanyFilterEntry[];
  activeCompany: string | null;
  onSelectCompany: (route: string | null) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="API providers"
      data-api-company-bar
      className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-stroke px-2 py-1.5"
    >
      <button
        type="button"
        role="tab"
        title="All providers"
        aria-selected={activeCompany === null}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onSelectCompany(null)}
        className={`h-6.5 shrink-0 rounded-md px-2 text-[11px] font-medium ${
          activeCompany === null
            ? "bg-selection-strong text-content"
            : "text-content/50 hover:bg-content/8 hover:text-content"
        }`}
      >
        All
      </button>
      {companies.map((company) => {
        const selected = activeCompany === company.route;
        const companyDisabled = apiCompanyDisabledReason(company.route);
        return (
          <button
            key={company.route}
            type="button"
            role="tab"
            title={
              companyDisabled
                ? `${company.label} (${companyDisabled.badge}: ${companyDisabled.detail})`
                : company.label
            }
            aria-label={company.label}
            aria-selected={selected}
            data-api-company={company.route}
            data-api-company-unavailable={companyDisabled ? "" : undefined}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onSelectCompany(selected ? null : company.route)}
            className={`grid size-6.5 shrink-0 place-items-center rounded-md ${
              selected
                ? "bg-selection-strong text-content"
                : companyDisabled
                  ? "text-content/30 hover:bg-content/8 hover:text-content/60"
                  : "text-content/50 hover:bg-content/8 hover:text-content"
            }`}
          >
            <ApiCompanyIcon route={company.route} className={`size-3.5 ${companyDisabled ? "opacity-55" : ""}`} />
          </button>
        );
      })}
    </div>
  );
}

/**
 * Topic: visible-but-disabled picker models
 * Single model option row in the picker flyout, kept visible but non-clickable with a reason badge when disabled.
 */
function ModelFlyoutOptionRow({
  item,
  index,
  tab,
  selected,
  highlighted,
  favorited,
  disabledReason,
  activeRef,
  onActive,
  onPick,
  onToggleFavorite,
}: {
  item: AgentModel;
  index: number;
  tab: ModelPickerTab;
  selected: boolean;
  highlighted: boolean;
  favorited: boolean;
  disabledReason: ModelDisabledReason | null;
  activeRef: RefObject<HTMLButtonElement | null>;
  onActive: (index: number) => void;
  onPick: (model: AgentModel) => void;
  onToggleFavorite: (id: string) => void;
}) {
  const provenance = item.provider?.name ?? HARNESS_TITLE[item.harness];
  const favLabel = favorited ? "Remove from favorites" : "Add to favorites";
  const disabled = Boolean(disabledReason);
  return (
    <div
      className={`group flex h-8 items-center rounded-lg px-1 ${
        disabled
          ? "text-content/30"
          : highlighted
            ? "bg-selection text-content"
            : "text-content hover:bg-content/5"
      }`}
      onMouseEnter={() => onActive(index)}
    >
      <button
        ref={highlighted ? activeRef : undefined}
        type="button"
        role="option"
        aria-selected={selected}
        aria-label={`${item.name}, ${provenance}${disabledReason ? `, ${disabledReason.badge}` : ""}`}
        disabled={disabled}
        title={disabledReason ? `${disabledReason.badge}: ${disabledReason.detail}` : undefined}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onPick(item)}
        className="flex min-w-0 flex-1 items-center gap-2 px-1.5 text-left text-[13px] disabled:cursor-not-allowed"
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {tab === "api" || tab === "incode" || tab === "favorites" ? (
            <HarnessIcon harness={item.harness} model={item.nativeId ?? item.id} className="size-3.5 shrink-0" />
          ) : null}
          <span className="min-w-0 flex-1 truncate">{item.name}</span>
        </span>
        {disabledReason ? (
          <span className="shrink-0 rounded bg-content/10 px-1.5 py-0.5 text-[10px] font-medium text-content/50">
            {disabledReason.badge}
          </span>
        ) : null}
      </button>
      {tab === "favorites" ? (
        <span className="max-w-24 shrink-0 truncate text-[10px] text-content/40">{provenance}</span>
      ) : null}
      <button
        type="button"
        title={favLabel}
        aria-label={favLabel}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.stopPropagation();
          onToggleFavorite(item.id);
        }}
        className={`grid size-6 shrink-0 place-items-center rounded-md transition-opacity ${
          favorited
            ? "text-content/60"
            : "text-content/35 opacity-0 group-hover:opacity-100 focus:opacity-100"
        }`}
      >
        <Star
          className="size-3.5"
          strokeWidth={1.75}
          fill={favorited ? "currentColor" : "none"}
        />
      </button>
      {selected ? (
        <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center">
          <Check className="size-3.5 text-content/55" strokeWidth={2} />
        </span>
      ) : null}
    </div>
  );
}

type ModelFlyoutProps = {
  anchor: HTMLButtonElement | { current: HTMLButtonElement | null };
  side?: "right" | "top";
  autoFocusSearch?: boolean;
  onDismiss?: (reason: "outside" | "escape") => void;
  harnesses: HarnessId[];
  harnessAvailable: (id: HarnessId) => boolean;
  tab: ModelPickerTab;
  models: AgentModel[];
  currentHarness: HarnessId;
  currentId: string;
  accountIdFor: (harness: HarnessId) => string;
  onSelectAccount: (provider: ProviderAccountProvider, accountId: string) => void;
  active: number;
  query: string;
  favorites: string[];
  searchRef: RefObject<HTMLInputElement | null>;
  onQuery: (query: string) => void;
  onSelectTab: (tab: ModelPickerTab) => void;
  onActive: (index: number) => void;
  onPick: (model: AgentModel) => void;
  onToggleFavorite: (id: string) => void;
};

function ModelFlyoutProviderRail({
  tab,
  harnesses,
  onSelectTab,
}: {
  tab: ModelPickerTab;
  harnesses: HarnessId[];
  onSelectTab: (tab: ModelPickerTab) => void;
}) {
  return (
    <nav
      role="tablist"
      aria-label="Providers"
      aria-orientation="vertical"
      className="flex w-11 shrink-0 flex-col items-center gap-1 overflow-y-auto overscroll-none border-r border-stroke p-1.5"
    >
      <ProviderTabButton
        title="Favorites"
        selected={tab === "favorites"}
        onSelect={() => onSelectTab("favorites")}
      >
        <Star
          className="size-4"
          strokeWidth={1.75}
          fill={tab === "favorites" ? "currentColor" : "none"}
        />
      </ProviderTabButton>
      {harnesses.map((harness) => (
        <ProviderTabButton
          key={harness}
          title={HARNESS_TITLE[harness]}
          selected={tab === harness}
          onSelect={() => onSelectTab(harness)}
        >
          <HarnessIcon harness={harness} className="size-4" />
        </ProviderTabButton>
      ))}
    </nav>
  );
}

/**
 * Topic: visible-but-disabled picker models
 * Grouped scrollable model list inside the picker flyout, computing `modelDisabledReason` per option.
 */
function ModelFlyoutResultsList({
  lockOverscroll,
  displayedModels,
  groups,
  tab,
  query,
  currentId,
  safeActive,
  favorites,
  harnessAvailable,
  accountIdFor,
  activeRef,
  onActive,
  onPick,
  onToggleFavorite,
}: {
  lockOverscroll: (el: HTMLDivElement | null) => void;
  displayedModels: AgentModel[];
  groups: ModelGroup[];
  tab: ModelPickerTab;
  query: string;
  currentId: string;
  safeActive: number;
  favorites: string[];
  harnessAvailable: (id: HarnessId) => boolean;
  accountIdFor: (harness: HarnessId) => string;
  activeRef: RefObject<HTMLButtonElement | null>;
  onActive: (index: number) => void;
  onPick: (model: AgentModel) => void;
  onToggleFavorite: (id: string) => void;
}) {
  return (
    <div
      ref={lockOverscroll}
      role="listbox"
      aria-label="Models"
      className="min-h-0 flex-1 overflow-y-auto overscroll-none p-1"
    >
      {displayedModels.length === 0 ? (
        <div className="px-2 py-3 text-[12px] text-content/50">
          {emptyModelsHint(tab, query, harnessAvailable)}
        </div>
      ) : (
        groups.map((group) => {
          const groupRoute =
            tab === "api" || tab === "incode"
              ? apiRouteOf(group.models[0]?.item.nativeId ?? group.models[0]?.item.id)
              : "";
          return (
          <div key={group.id} role={group.name ? "group" : undefined} aria-label={group.name}>
            {group.name ? (
              <div className="flex items-center gap-1.5 px-2.5 pb-1 pt-2 text-[10px] font-medium uppercase tracking-wide text-content/40">
                {groupRoute ? <ApiCompanyIcon route={groupRoute} className="size-3 shrink-0 opacity-85" /> : null}
                <span>{group.name}</span>
              </div>
            ) : null}
            {group.models.map(({ item, index }) => (
              <ModelFlyoutOptionRow
                key={item.id}
                item={item}
                index={index}
                tab={tab}
                selected={item.id === currentId}
                highlighted={index === safeActive}
                favorited={favorites.includes(item.id)}
                disabledReason={modelDisabledReason(
                  item,
                  harnessAvailable,
                  accountIdFor(item.harness),
                )}
                activeRef={activeRef}
                onActive={onActive}
                onPick={onPick}
                onToggleFavorite={onToggleFavorite}
              />
            ))}
          </div>
          );
        })
      )}
    </div>
  );
}

function useModelFlyoutDisplay(tab: ModelPickerTab, models: AgentModel[], active: number) {
  const [companyFilter, setCompanyFilter] = useState<string | null>(null);
  const showCompanyIcons = tab === "incode" || tab === "api";
  const companies = useMemo(() => collectApiCompanies(showCompanyIcons, models), [showCompanyIcons, models]);
  useEffect(() => setCompanyFilter(null), [tab]);
  const activeCompany =
    companyFilter && companies.some((c) => c.route === companyFilter) ? companyFilter : null;
  const displayedModels = useMemo(
    () =>
      activeCompany
        ? models.filter((item) => apiRouteOf(item.nativeId ?? item.id) === activeCompany)
        : models,
    [activeCompany, models],
  );
  const groups = modelGroups(tab, displayedModels);
  const safeActive = Math.min(Math.max(0, active), Math.max(0, displayedModels.length - 1));
  return { showCompanyIcons, companies, activeCompany, setCompanyFilter, displayedModels, groups, safeActive };
}

function ModelFlyout(props: ModelFlyoutProps) {
  const {
    anchor, side = "right", autoFocusSearch = false, onDismiss, harnesses, harnessAvailable,
    tab, models, currentHarness, currentId, accountIdFor, onSelectAccount,
    active, query, favorites, searchRef,
    onQuery, onSelectTab, onActive, onPick, onToggleFavorite,
  } = props;
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const activeRef = useRef<HTMLButtonElement>(null);
  const {
    showCompanyIcons, companies, activeCompany, setCompanyFilter,
    displayedModels, groups, safeActive,
  } = useModelFlyoutDisplay(tab, models, active);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [safeActive]);

  useEffect(() => {
    if (!autoFocusSearch) return;
    const frame = requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [autoFocusSearch, searchRef]);

  return (
    <Popover
      anchor={anchor}
      side={side}
      gap={side === "right" ? SUBMENU_OVERLAP : undefined}
      width={MODEL_MENU_WIDTH}
      minHeight={MODEL_MENU_FRAME_HEIGHT}
      maxHeight={MODEL_MENU_FRAME_HEIGHT}
      layer={LAYER.submenu}
      role="dialog"
      aria-label="Models"
      onDismiss={onDismiss}
      onKeyDown={(event) =>
        handleFlyoutListKeyDown(event, displayedModels, safeActive, onActive, onPick)
      }
      data-model-picker
      style={{ height: MODEL_MENU_HEIGHT }}
      className="flex min-h-0 overflow-hidden font-sans"
    >
      <ModelFlyoutProviderRail tab={tab} harnesses={harnesses} onSelectTab={onSelectTab} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <label className="flex shrink-0 items-center gap-2 border-b border-stroke px-3 py-2.5 text-content/50">
          <Search className="size-3.5 shrink-0" strokeWidth={1.75} />
          <input
            ref={searchRef}
            type="text"
            value={query}
            placeholder="Search models"
            aria-label="Search models"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-content outline-none placeholder:text-content/40"
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={(event) =>
              handleFlyoutSearchKeyDown(event, displayedModels, safeActive, onActive, onPick)
            }
          />
        </label>
        {tab !== "favorites" && supportsProviderAccounts(tab) ? (
          <ModelFlyoutAccountBar
            provider={tab}
            activeAccountId={accountIdFor(tab)}
            activeModel={tab === currentHarness ? currentId : undefined}
            onSelectAccount={(accountId) => onSelectAccount(tab, accountId)}
          />
        ) : null}
        {showCompanyIcons && companies.length > 0 ? (
          <ModelFlyoutCompanyBar
            companies={companies}
            activeCompany={activeCompany}
            onSelectCompany={(route) => {
              setCompanyFilter(route);
              onActive(0);
            }}
          />
        ) : null}
        <ModelFlyoutResultsList
          lockOverscroll={lockOverscroll}
          displayedModels={displayedModels}
          groups={groups}
          tab={tab}
          query={query}
          currentId={currentId}
          safeActive={safeActive}
          favorites={favorites}
          harnessAvailable={harnessAvailable}
          accountIdFor={accountIdFor}
          activeRef={activeRef}
          onActive={onActive}
          onPick={onPick}
          onToggleFavorite={onToggleFavorite}
        />
      </div>
    </Popover>
  );
}

function ProviderTabButton({
  title,
  selected,
  onSelect,
  children,
}: {
  title: string;
  selected: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      title={title}
      aria-label={title}
      aria-selected={selected}
      onMouseDown={(event) => event.preventDefault()}
      onMouseEnter={selected ? undefined : onSelect}
      onClick={onSelect}
      className={`grid size-8 shrink-0 place-items-center rounded-md ${
        selected ? "bg-selection-strong text-content" : "text-content/45 hover:bg-content/8 hover:text-content"
      }`}
    >
      <span className="shrink-0">{children}</span>
    </button>
  );
}
