// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  AppWindow,
  Bell,
  Bot,
  Brain,
  Building,
  CaseSensitive,
  Check,
  ChevronDown,
  Clock,
  CloudUpload,
  Database,
  Eye,
  FileScript,
  Folder,
  Gauge,
  GitBranch,
  Globe,
  ImagePlus,
  Info,
  Key,
  PanelTop,
  ListBullet,
  LogIn,
  Mail,
  MessageMultiple,
  MessageSquare,
  Mic,
  Monitor,
  Palette,
  Pencil,
  Pipette,
  Plug,
  Share,
  Shield,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Terminal,
  Trash2,
  User,
  UserCircle,
  Users,
  Wrench,
  type IconComponent,
} from "../../../shared/ui/icons";
import {
  ColorPickerPopover,
  ColorSwatchRow,
} from "../../../shared/ui/ColorPickerPopover";
import { Popover } from "../../../shared/ui/Popover";
import { IS_MAC, IS_WIN } from "../../../platform/tauri/platform";
import { ACCENT_COLOR_DEFAULT } from "../model/appearance";
// The font control uses the same values as the app's startup preference.
import {
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  FONT_SIZE_STEP,
  loadFontSize,
  saveFontSize,
  watchFontSize,
} from "../model/fontScale";
import { isSettingShown, loadAutosave, saveAutosave, subscribeAutosave } from "../model/settings";
import { playCue } from "../model/sounds";
import { openNotificationSettings } from "../../notifications/model/notifications";

/**
 * The building blocks every Settings page is made of: the page header, the
 * titled card (`Group`), a labelled `Row`, and the controls that go in one
 * (`Toggle`, `Select`, `Segmented`, `Slider`, the accent colour picker).
 * Used by `SettingsView.tsx` and the pages split out of it. `Group` and `Row`
 * flash when Settings search lands on them: `SettingsView` provides
 * `RevealedSetting`, and both carry `settingDomId(id)` so search can scroll
 * to them.
 */

export const settingDomId = (id: string) => `setting-${id}`;

/** The row or group Settings just jumped to, so it can flash where you landed. */
export const RevealedSetting = createContext<string | null>(null);

/** True inside `SettingsTabs`, so section `Group` cards omit redundant `<h2>` headings. */
export const InsideSettingsTab = createContext(false);

/** Small info icon whose `title` renders via Watchman's glass `GlobalTooltip`. */
export function InfoTooltip({
  text,
  className = "",
}: {
  text?: string | null;
  className?: string;
}) {
  if (!text) return null;
  return (
    <button
      type="button"
      title={text}
      aria-label={text}
      data-tauri-drag-region="false"
      className={`inline-flex shrink-0 items-center justify-center rounded p-0.5 text-content/40 outline-none hover:text-content/75 focus-visible:text-content/80 ${className}`}
    >
      <Info className="size-3.5" strokeWidth={1.75} aria-hidden />
    </button>
  );
}

export type SettingsTabItem = {
  id: string;
  label: string;
  icon?: ReactNode;
  description?: string;
  settingIds?: readonly string[];
  shown?: boolean;
  content: ReactNode;
};

const TAB_ICON_BY_ID: Record<string, IconComponent> = {
  // General
  text: CaseSensitive,
  alerts: Bell,
  workspace: AppWindow,
  about: Info,
  // Appearance
  theme: Palette,
  color: Pipette,
  translucency: Eye,
  background: ImagePlus,
  layout: PanelTop,
  // Agents
  sessions: Clock,
  limits: Gauge,
  subagents: Users,
  models: Sparkles,
  orchestrator: Share,
  identity: Shield,
  coverage: ListBullet,
  // Chat
  transcript: MessageMultiple,
  chat: MessageSquare,
  composer: Pencil,
  editor: FileScript,
  extras: Sparkles,
  browser: Globe,
  "session-log": Database,
  // Providers
  accounts: UserCircle,
  clis: Terminal,
  keys: Key,
  hooks: Plug,
  // Inbox & Research
  notifications: Bell,
  model: Sparkles,
  sources: Globe,
  // Voice
  dictation: Mic,
  replies: MessageSquare,
  "voice-mode": Bot,
  // Phones
  "phone-link": CloudUpload,
  "local-access": Smartphone,
  // Account & Connectors & Team
  sync: UserCircle,
  apps: Key,
  engine: Brain,
  connectors: Plug,
  "agent-mail": Mail,
  teams: Users,
  "owner-key": Key,
  // Plugins, Archive, Worktrees
  library: Plug,
  "sign-in": LogIn,
  "mcp-sources": Database,
  projects: Folder,
  conversations: MessageMultiple,
  worktrees: GitBranch,
  cleanup: Trash2,
  // DNA / fallback
  user: User,
  agent: Bot,
  company: Building,
  privacy: Shield,
};

function resolveTabIcon(tab: SettingsTabItem): ReactNode {
  if (tab.icon) return tab.icon;
  const Icon = TAB_ICON_BY_ID[tab.id] ?? (tab.id.includes("local") ? Monitor : tab.id.includes("tool") ? Wrench : SlidersHorizontal);
  return <Icon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />;
}

/**
 * Single-row icon tab bar dividing a Settings page into focused sections.
 * Desktop: active tab shows icon + one-word label; inactive tabs are icon-only
 * at rest and slide open smoothly on hover/focus so tabs never wrap to 2–3 lines.
 * Mobile: compact icon-only tabs with active highlight and tooltip/aria-label.
 */
export function SettingsTabs({
  label,
  tabs,
  defaultTab,
}: {
  label: string;
  tabs: SettingsTabItem[];
  defaultTab?: string;
}) {
  const revealed = useContext(RevealedSetting);
  const visibleTabs = tabs.filter(
    (tab) =>
      tab.shown !== false &&
      (!tab.settingIds?.length || tab.settingIds.some((id) => isSettingShown(id))),
  );
  const [selectedId, setSelectedId] = useState(
    () => defaultTab ?? visibleTabs[0]?.id ?? "",
  );

  useEffect(() => {
    if (!revealed) return;
    const match = visibleTabs.find((tab) =>
      tab.settingIds?.includes(revealed),
    );
    if (match && match.id !== selectedId) {
      setSelectedId(match.id);
    }
  }, [revealed, visibleTabs, selectedId]);

  const currentTab =
    visibleTabs.find((tab) => tab.id === selectedId) ?? visibleTabs[0];
  if (!currentTab) return null;

  return (
    <div>
      {visibleTabs.length > 1 ? (
        <div className="mb-5 flex min-w-0 items-center gap-2">
          <div
            role="tablist"
            aria-label={label}
            data-settings-tablist
            className="inline-flex max-w-full flex-nowrap items-center gap-0.5 overflow-x-auto rounded-lg border border-content/10 bg-content/[0.02] p-0.5 text-[12px] [scrollbar-width:none]"
          >
            {visibleTabs.map((tab) => {
              const selected = tab.id === currentTab.id;
              const tooltip = tab.description ? `${tab.label} — ${tab.description}` : tab.label;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-label={tab.label}
                  title={tooltip}
                  data-settings-tab={tab.id}
                  data-active={selected ? "true" : undefined}
                  onClick={() => setSelectedId(tab.id)}
                  className={`settings-tab-btn inline-flex h-7 shrink-0 items-center rounded-[6px] transition-[background-color,color,padding,gap] duration-200 ease-out ${
                    selected
                      ? "bg-selection font-medium text-content max-sm:text-accent"
                      : "text-content/55 hover:bg-content/5 hover:text-content"
                  }`}
                >
                  <span className="grid size-4 shrink-0 place-items-center">
                    {resolveTabIcon(tab)}
                  </span>
                  <span className="settings-tab-label">{tab.label}</span>
                </button>
              );
            })}
          </div>
          {currentTab.description ? (
            <InfoTooltip text={currentTab.description} />
          ) : null}
        </div>
      ) : null}
      <InsideSettingsTab.Provider value={true}>
        <div>{currentTab.content}</div>
      </InsideSettingsTab.Provider>
    </div>
  );
}

export function PageHeader({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <header className="pb-4">
      <div className="flex items-center gap-2">
        <h1 className="text-[20px] font-semibold leading-tight text-content">
          {title}
        </h1>
        {description ? <InfoTooltip text={description} /> : null}
      </div>
    </header>
  );
}

/**
 * A titled card of related settings. Everything on a page lives in one, so a
 * page reads as a handful of topics instead of one long list of switches.
 * Inside `SettingsTabs`, its redundant section heading is hidden and its
 * explanation lives in an info tooltip.
 */
export function Group({
  id,
  title,
  description,
  action,
  hideTitle = false,
  children,
}: {
  /** Matches a `SETTINGS_INDEX` id when the whole card is the search target. */
  id?: string;
  title: ReactNode;
  description?: string;
  action?: ReactNode;
  hideTitle?: boolean;
  children: ReactNode;
}) {
  const revealed = useContext(RevealedSetting);
  const insideTab = useContext(InsideSettingsTab);
  const flash = id != null && revealed === id;
  // A card the phone leaves out (`settings.ts` PHONE_HIDDEN_SETTINGS).
  if (id != null && !isSettingShown(id)) return null;
  const omitHeading = insideTab || hideTitle;

  return (
    <section
      id={id ? settingDomId(id) : undefined}
      data-setting-id={id}
      className={insideTab ? "pt-6 first:pt-0" : "pt-8 first:pt-0"}
    >
      {!omitHeading || action ? (
        <div className="flex items-center justify-between gap-4 pb-2.5">
          {!omitHeading ? (
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <h2 className="text-[13px] font-semibold text-content">{title}</h2>
              {description ? <InfoTooltip text={description} /> : null}
            </div>
          ) : (
            <div className="flex min-w-0 items-center">
              {description ? <InfoTooltip text={description} /> : null}
            </div>
          )}
          {action ? <div className="shrink-0">{action}</div> : null}
        </div>
      ) : null}
      <div
        className={`overflow-hidden rounded-xl border bg-content/3 transition-colors ${
          flash ? "border-accent/60" : "border-content/10"
        }`}
      >
        {children}
      </div>
    </section>
  );
}

export function Row({
  id,
  label,
  description,
  status,
  children,
}: {
  /** Matches a `SETTINGS_INDEX` id so search can scroll here. */
  id?: string;
  label: ReactNode;
  description?: string;
  /** Live runtime status or error (not explanatory help prose). */
  status?: ReactNode;
  children?: ReactNode;
}) {
  const revealed = useContext(RevealedSetting);
  const flash = id != null && revealed === id;
  // A row the phone leaves out (`settings.ts` PHONE_HIDDEN_SETTINGS).
  if (id != null && !isSettingShown(id)) return null;

  return (
    <div
      id={id ? settingDomId(id) : undefined}
      data-setting-id={id}
      className={`settings-row flex items-start gap-6 border-b border-content/5 px-4 py-3.5 transition-colors last:border-b-0 ${
        flash ? "bg-accent/10" : ""
      }`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-[13px] font-medium text-content">
          <span className="min-w-0">{label}</span>
          {description ? <InfoTooltip text={description} /> : null}
        </div>
        {status ? (
          <div className="mt-1 text-[12px] leading-relaxed text-content/45">
            {status}
          </div>
        ) : null}
      </div>
      <div className="settings-row-control flex min-w-0 max-w-[60%] shrink-0 flex-wrap items-center justify-end gap-2">
        {children}
      </div>
    </div>
  );
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  optionIdPrefix,
  disabled = false,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  optionIdPrefix?: string;
  /** Greyed out, and no option can be chosen. */
  disabled?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      className="inline-grid max-w-full shrink-0 gap-0.5 rounded-md border border-content/10 p-0.5 text-[12px]"
      style={{
        gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))`,
      }}
    >
      {options.map((option) => (
        <button
          id={
            optionIdPrefix
              ? `${optionIdPrefix}-${option.value.toLowerCase()}`
              : undefined
          }
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          className={`min-w-0 rounded-[5px] px-2.5 py-1 disabled:cursor-not-allowed disabled:opacity-40 ${
            value === option.value
              ? "bg-selection text-content"
              : "text-content/50 hover:text-content"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Shows the live font preference in General settings and in the dev preview.
 * Topic: watchman font sizing
 */
export function FontSizeSetting() {
  // Follow changes from this window and from other Watchman windows.
  const [fontSize, setFontSize] = useState(loadFontSize);
  useEffect(() => watchFontSize(setFontSize), []);

  return (
    <Group title="Text">
      <Row
        id="font-size"
        label="Font size"
        description="Adjust text throughout Watchman. 0% is the default."
      >
        <Slider
          label="Font size"
          value={fontSize}
          display={`${fontSize > 0 ? "+" : ""}${fontSize}%`}
          min={FONT_SIZE_MIN}
          max={FONT_SIZE_MAX}
          step={FONT_SIZE_STEP}
          onChange={saveFontSize}
        />
      </Row>
    </Group>
  );
}

export function Slider({
  label,
  value,
  display,
  min,
  max,
  step = 1,
  onChange,
  disabled = false,
}: {
  label: string;
  value: number;
  display: string;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  disabled?: boolean;
}) {
  return (
    <div
      className={`flex w-56 max-w-full items-center gap-3 ${disabled ? "opacity-40" : ""}`}
    >
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-label={label}
        disabled={disabled}
        className="sidebar-opacity-slider min-w-0 flex-1 disabled:cursor-not-allowed"
        onChange={(event) => onChange(Number(event.target.value))}
      />
      {/* Keep slider readouts ("Max", "100K", "300 steps", "10 turns") on one line inside the card. */}
      <span className="min-w-[4.5rem] shrink-0 whitespace-nowrap text-right text-[12px] text-content tabular-nums">
        {display}
      </span>
    </div>
  );
}

const ACCENT_COLOR_PRESETS = [
  "#4da3f5",
  "#8b5cf6",
  "#ec4899",
  "#ef4444",
  "#f59e0b",
  "#10b981",
] as const;

export function AccentColorPicker({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const colorIndex = value
    ? ACCENT_COLOR_PRESETS.indexOf(
        value as (typeof ACCENT_COLOR_PRESETS)[number],
      )
    : -1;
  const presetIndex = value == null ? 0 : colorIndex >= 0 ? colorIndex + 1 : -1;

  return (
    <div ref={root} className="w-48">
      <ColorSwatchRow
        colors={["var(--color-content)", ...ACCENT_COLOR_PRESETS]}
        labels={["Default", "Blue", "Violet", "Pink", "Red", "Orange", "Green"]}
        colorIndex={presetIndex >= 0 ? presetIndex : undefined}
        customColor={presetIndex < 0 ? (value ?? undefined) : undefined}
        customPickerOpen={open}
        onPickIndex={(index) => {
          setOpen(false);
          onChange(
            index === 0
              ? ACCENT_COLOR_DEFAULT
              : (ACCENT_COLOR_PRESETS[index - 1] ?? ACCENT_COLOR_PRESETS[0]),
          );
        }}
        onToggleCustom={() => setOpen((current) => !current)}
      />
      {open ? (
        <Popover
          anchor={root}
          side="bottom"
          align="end"
          width={248}
          onDismiss={() => setOpen(false)}
          className="px-2 pb-2"
        >
          <ColorPickerPopover
            value={value ?? ACCENT_COLOR_PRESETS[0]}
            onChange={onChange}
          />
        </Popover>
      ) : null}
    </div>
  );
}

/** macOS keeps the decision after the first prompt; only System Settings can flip it. Windows toasts are governed by Settings > Notifications. */
export function NotificationsBlocked() {
  return (
    <span className="flex items-center gap-2 text-[12px] text-content/45">
      Permission needed
      {IS_MAC || IS_WIN ? (
        <button
          type="button"
          onClick={() => {
            void openNotificationSettings().catch(() => {});
          }}
          className="rounded-md border border-content/10 px-2 py-1 text-content/70 hover:bg-content/10 hover:text-content"
        >
          Open System Settings
        </button>
      ) : null}
    </span>
  );
}

/** The Autosave switch, live: the same setting the editor reads (`model/settings.ts`). */
export function AutosaveToggle() {
  const on = useSyncExternalStore(subscribeAutosave, loadAutosave, loadAutosave);
  return <Toggle label="Autosave" on={on} onChange={(next) => void saveAutosave(next)} />;
}

export function Toggle({
  label,
  on,
  onChange,
  disabled = false,
}: {
  label: string;
  on: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={on}
      disabled={disabled}
      onClick={() => {
        onChange(!on);
        playCue("switch");
      }}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
        on ? "bg-accent" : "bg-content/20"
      }`}
    >
      <span
        className={`absolute top-0.5 size-4 rounded-full bg-white transition-[left] ${
          on ? "left-4.5" : "left-0.5"
        }`}
      />
    </button>
  );
}

type SelectOption = { value: string; label: string; icon?: ReactNode; group?: string };

function handleSelectMenuKey(
  e: ReactKeyboardEvent<HTMLDivElement>,
  options: SelectOption[],
  active: number,
  value: string,
  setActive: (updater: (i: number) => number) => void,
  onChange: (value: string) => void,
  closeMenu: () => void,
  pick: (value: string) => void,
) {
  if (e.key === "ArrowDown") {
    e.preventDefault();
    setActive((i) => Math.min(options.length - 1, i + 1));
    return;
  }
  if (e.key === "ArrowUp") {
    e.preventDefault();
    setActive((i) => Math.max(0, i - 1));
    return;
  }
  if (e.key === "Home") {
    e.preventDefault();
    setActive(() => 0);
    return;
  }
  if (e.key === "End") {
    e.preventDefault();
    setActive(() => options.length - 1);
    return;
  }
  if (e.key === "Tab") {
    const option = options[active];
    if (option && option.value !== value) onChange(option.value);
    closeMenu();
    return;
  }
  if (e.key === "Enter") {
    e.preventDefault();
    const option = options[active];
    if (option) pick(option.value);
  }
}

function SelectMenuPopover({
  anchor,
  label,
  listId,
  options,
  value,
  active,
  activeOptionRef,
  onDismiss,
  onKeyDown,
  onHover,
  onPick,
}: {
  anchor: { current: HTMLDivElement | null };
  label: string;
  listId: string;
  options: SelectOption[];
  value: string;
  active: number;
  activeOptionRef: { current: HTMLButtonElement | null };
  onDismiss: (reason: string) => void;
  onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => void;
  onHover: (index: number) => void;
  onPick: (value: string) => void;
}) {
  const activeId = options[active] != null ? `${listId}-opt-${active}` : undefined;
  return (
    <Popover
      anchor={anchor}
      side="bottom"
      align="end"
      width={280}
      maxHeight={320}
      autoFocus
      onDismiss={onDismiss}
      role="listbox"
      aria-label={label}
      aria-activedescendant={activeId}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="overflow-y-auto overscroll-contain p-1"
    >
      {options.map((option, index) => {
        const isSelected = option.value === value;
        const highlighted = index === active;
        const heading = option.group && option.group !== options[index - 1]?.group ? option.group : null;
        return (
          <Fragment key={option.value}>
            {heading ? (
              <div role="presentation" className="px-2 pb-1 pt-2 text-[11px] font-medium text-content/50">
                {heading}
              </div>
            ) : null}
            <button
              ref={highlighted ? activeOptionRef : undefined}
              type="button"
              id={`${listId}-opt-${index}`}
              role="option"
              tabIndex={-1}
              aria-selected={isSelected}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => onHover(index)}
              onClick={() => onPick(option.value)}
              className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] ${
                highlighted || isSelected ? "bg-selection text-content" : "text-content hover:bg-content/5"
              }`}
            >
              {option.icon ? (
                <span className="grid size-4 shrink-0 place-items-center">{option.icon}</span>
              ) : null}
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              {isSelected ? <Check className="size-3.5 shrink-0" strokeWidth={2.25} /> : null}
            </button>
          </Fragment>
        );
      })}
    </Popover>
  );
}

/** Theme-aware dropdown for a Settings row: a trigger button opening a Popover listbox. Used instead of a native select, whose option popup is OS-rendered and unreadable in dark mode on Windows/Linux. */
export function Select({
  label,
  value,
  options,
  onChange,
  onOpen,
}: {
  label: string;
  value: string;
  /** `group`: the heading an option is listed under, shown where the group changes (an API source's free models). */
  options: SelectOption[];
  onChange: (value: string) => void;
  /** Runs each time the listbox opens. */
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const [active, setActive] = useState(() => Math.max(0, options.findIndex((option) => option.value === value)));
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const activeOption = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const selected = options.find((option) => option.value === value);

  useEffect(() => {
    if (!open) return;
    setActive(Math.max(0, options.findIndex((option) => option.value === value)));
  }, [open, value, options]);

  useEffect(() => {
    if (open) onOpenRef.current?.();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    activeOption.current?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const closeMenu = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  const pick = (next: string) => {
    onChange(next);
    closeMenu();
  };

  return (
    <div ref={root} className="relative max-w-52">
      <button
        type="button"
        ref={trigger}
        aria-label={`${label}: ${selected?.label ?? value}`}
        aria-expanded={open}
        aria-haspopup="listbox"
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 rounded-md border border-content/10 bg-content/5 px-2 py-1 text-left text-[12px] text-content outline-none hover:border-content/20"
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          {selected?.icon ? <span className="grid size-4 shrink-0 place-items-center">{selected.icon}</span> : null}
          <span className="min-w-0 truncate">{selected ? selected.label : value}</span>
        </span>
        <ChevronDown
          className={`size-3.5 shrink-0 text-content/50 transition-transform ${open ? "rotate-180" : ""}`}
          strokeWidth={1.75}
        />
      </button>
      {open ? (
        <SelectMenuPopover
          anchor={root}
          label={label}
          listId={listId}
          options={options}
          value={value}
          active={active}
          activeOptionRef={activeOption}
          onDismiss={(reason) => {
            setOpen(false);
            if (reason === "escape") trigger.current?.focus();
          }}
          onKeyDown={(e) => handleSelectMenuKey(e, options, active, value, setActive, onChange, closeMenu, pick)}
          onHover={setActive}
          onPick={pick}
        />
      ) : null}
    </div>
  );
}
