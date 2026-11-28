// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { worksHere } from "../../../platform/web/surface";
import {
  DEFAULT_SESSION_CAPTURE,
  KEEP_DAY_CHOICES,
  loadSessionCaptureSettings,
  saveSessionCaptureSettings,
  type SessionCaptureSettings,
} from "../../sessions/data/sessionCaptureSettings";
import { AgentsPage } from "./AgentsSettings";
import { DesignModelsSettings } from "./DesignModelsSettings";
import { ServicesPage } from "./ServicesPage";
import { DnaPage } from "../../dna/ui/DnaPage";
import { ProjectSitesPage } from "./ProjectSitesPage";
import { ProjectSecretsPage } from "./ProjectSecretsPage";
import {
  ArrowDownCircle,
  ImagePlus,
  Loader,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from "../../../shared/ui/icons";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import { Popover } from "../../../shared/ui/Popover";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { SocialLinks } from "../../../shared/ui/SocialLinks";
import { InboxPage } from "./InboxSettings";
import { ProvidersPage } from "./ProvidersPage";
import { BrowserSnapshotSettings, type BrowserCardProps } from "./BrowserSnapshotSettings";
import {
  AccentColorPicker,
  AutosaveToggle,
  FontSizeSetting,
  Group,
  InfoTooltip,
  NotificationsBlocked,
  RevealedSetting,
  Row,
  Segmented,
  Select,
  settingDomId,
  SettingsTabs,
  Slider,
  Toggle,
} from "./settingsControls";
import { GradientBlurBackground } from "./GradientBlurBackground";
import { RemoveProjectDialog } from "../../projects/ui/RemoveProjectDialog";
import { WindowControls } from "../../../app/shell/WindowControls";
import { OverlayNav } from "../../../app/shell/TitleBar";
import { saveAutostartChoice } from "../../../app/systemSetup";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { useColorScheme } from "../../../shared/hooks/useColorScheme";
import {
  applyChatBackground,
  applyChatBackgroundEmptyOpacity,
  applyChatBackgroundSessionOpacity,
  applyChatBackgroundScope,
  applyAccentColor,
  applyBodyGlass,
  applySidebarBlur,
  applySidebarOpacity,
  applyThemeDarkLightness,
  applyThemePreference,
  applyThemeTint,
  BODY_GLASS_DEFAULT,
  ACCENT_COLOR_DEFAULT,
  CHAT_BACKGROUND_EMPTY_OPACITY_DEFAULT,
  CHAT_BACKGROUND_OPACITY_MAX,
  CHAT_BACKGROUND_OPACITY_MIN,
  CHAT_BACKGROUND_SESSION_OPACITY_DEFAULT,
  CHAT_BACKGROUND_SCOPE_DEFAULT,
  THEME_PREFERENCE_DEFAULT,
  chatBackgroundSrc,
  loadBodyGlass,
  loadAccentColor,
  loadChatBackgroundEmptyOpacity,
  loadChatBackgroundPath,
  loadChatBackgroundSessionOpacity,
  loadChatBackgroundScope,
  loadNewThreadBackgroundEffect,
  loadThemeDarkLightness,
  loadThemePreference,
  loadSidebarBlur,
  loadSidebarOpacity,
  loadThemeHue,
  loadThemeSaturation,
  loadTranscriptLayout,
  loadTranscriptAnchor,
  saveBodyGlass,
  saveAccentColor,
  saveChatBackgroundEmptyOpacity,
  saveChatBackgroundPath,
  saveChatBackgroundSessionOpacity,
  saveChatBackgroundScope,
  setNewThreadBackgroundEffect,
  saveThemeDarkLightness,
  saveThemePreference,
  saveSidebarBlur,
  saveSidebarOpacity,
  saveThemeHue,
  saveThemeSaturation,
  saveTranscriptLayout,
  saveTranscriptAnchor,
  syncNativeGlass,
  TRANSCRIPT_ANCHOR_CHANGE_EVENT,
  loadShowExcludedFiles,
  saveShowExcludedFiles,
  SHOW_EXCLUDED_FILES_DEFAULT,
  SIDEBAR_BLUR_DEFAULT,
  SIDEBAR_BLUR_MAX,
  SIDEBAR_BLUR_MIN,
  SIDEBAR_OPACITY_DEFAULT,
  SIDEBAR_OPACITY_MAX,
  SIDEBAR_OPACITY_MIN,
  THEME_DARK_LIGHTNESS_DEFAULT,
  THEME_DARK_LIGHTNESS_MAX,
  THEME_DARK_LIGHTNESS_MIN,
  THEME_HUE_DEFAULT,
  THEME_HUE_MAX,
  THEME_HUE_MIN,
  THEME_SATURATION_DEFAULT,
  THEME_SATURATION_MAX,
  THEME_SATURATION_MIN,
  type ThemePreference,
  type ChatBackgroundScope,
  NEW_THREAD_BACKGROUND_EFFECTS,
  NEW_THREAD_BACKGROUND_EFFECT_LABELS,
  NEW_THREAD_BACKGROUND_EFFECT_DESCRIPTIONS,
  NEW_THREAD_BACKGROUND_EFFECT_DEFAULT,
  type NewThreadBackgroundEffect,
  type TranscriptLayout,
  BACKGROUND_DOTS_DEFAULT,
  loadBackgroundDots,
  saveBackgroundDots,
  subscribeBackgroundDots,
} from "../model/appearance";
import {
  pickAndSaveChatBackground,
  removeChatBackground,
} from "../../projects/model/chatBackground";
import {
  applyUiScale,
  loadUiScale,
  saveUiScale,
  subscribeUiScale,
  defaultUiScale,
  UI_SCALE_PERCENTS,
} from "../model/uiScale";
import {
  prettyCwd,
  projectKey,
  projectName,
} from "../../../shared/lib/paths";
import { IS_LINUX, IS_MAC, IS_WIN } from "../../../platform/tauri/platform";
import {
  loadArchivedProjects,
  looksLikeProject,
  subscribeArchivedProjects,
  type ArchivedProject,
  type RecentProject,
} from "../../projects/model/recents";
import { sessionDisplayTitle } from "../../sessions/model/session";
import {
  saveOpenLinksInWatchman,
  savePacedReveal,
  saveReadAttachmentsLocally,
  useOpenLinksInWatchman,
  usePacedReveal,
  useReadAttachmentsLocally,
} from "../model/displayPrefs";
import {
  loadSessionSidebarFilters,
  saveSessionSidebarFilters,
} from "../../sessions/model/sessionFilters";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import {
  loadTabGroupLabels,
  resolveTabGroupLabel,
} from "../../workspace/model/tabGroups";
import {
  filterKeybindings,
  currentKeybindings,
  loadCloseToTray,
  loadCollapsedProjectRailMode,
  loadComposerRunner,
  loadMinibarPet,
  saveMinibarPet,
  loadMinibarButton,
  saveMinibarButton,
  loadChatAgentTools,
  loadDiffViewer,
  loadFileTabMode,
  loadFollowUpBehavior,
  loadFormatOnSave,
  loadGridArcadeEnabled,
  loadLiveAgentsEnabled,
  loadCleanFinishedWorktrees,
  saveCleanFinishedWorktrees,
  subscribeCleanFinishedWorktrees,
  loadModelControls,
  loadNotesEnabled,
  loadKeybindingOverrides,
  loadQuickComposerEnabled,
  loadQuickComposerShortcut,
  loadTabAnimationsEnabled,
  saveCloseToTray,
  saveCollapsedProjectRailMode,
  saveComposerRunner,
  saveChatAgentTools,
  saveDiffViewer,
  saveFileTabMode,
  saveFollowUpBehavior,
  saveFormatOnSave,
  saveGridArcadeEnabled,
  saveLiveAgentsEnabled,
  saveModelControls,
  saveNotesEnabled,
  saveKeybindingOverride,
  validateKeybindingShortcut,
  saveQuickComposerEnabled,
  saveQuickComposerShortcut,
  subscribeKeybindings,
  type KeybindingOverride,
  saveTabAnimationsEnabled,
  searchSettings,
  isSettingShown,
  isSettingsSectionShown,
  settingsSectionDescription,
  settingsSectionLabel,
  shownSettingsSection,
  COLLAPSED_PROJECT_RAIL_MODE_DEFAULT,
  type CollapsedProjectRailMode,
  type DiffViewer,
  type FileTabMode,
  type FollowUpBehavior,
  type ModelControls,
  type SettingsSearchResult,
  type SettingsSectionId,
} from "../model/settings";
import { loadSoundsEnabled, saveSoundsEnabled } from "../model/sounds";
import { GuardsPage } from "../../memory/ui/GuardsPage";
import { RulesPage } from "../../memory/ui/RulesPage";
import { VoicePage } from "../../voice/ui/VoicePage";
import { VoiceHelpBlob } from "../../voice-help/ui/VoiceHelpBlob";
import { NotificationVoiceSetting, useNotificationVoice } from "../../voice/ui/NotificationVoiceSetting";
import { PetPicker } from "./PetPicker";
import { loadMinimizeToBar, saveMinimizeToBar } from "../../minibar/model/minibar";
import { saveNotifySpeak } from "../../voice/model/voicePreferences";
import { ProfilePage } from "../../profile/ui/ProfilePage";
import { PhonesPage } from "../../phones/ui/PhonesPage";
import { PermissionsPage } from "../../permissions/ui/PermissionsPage";
import { TeamSettingsPage } from "../../team/ui/TeamSettingsPage";
import { AccountPage } from "../../account/ui/AccountPage";
import { CompaniesPage } from "../../spaces/ui/CompaniesPage";
import { ConnectorsPage } from "../../spaces/ui/ConnectorsPage";
import { setQuickComposerShortcut } from "../../quick-composer/model/quickComposer";
import {
  isGlobalShortcut,
  QUICK_COMPOSER_DEFAULT_SHORTCUT,
  quickComposerShortcutLabel,
  quickComposerShortcutPreview,
  shortcutFromKeyEvent,
} from "../../quick-composer/model/quickComposerShortcut";
import {
  cachedNotificationPermission,
  loadNotificationsEnabled,
  probeNotificationPermission,
  requestNotificationPermission,
  saveNotificationsEnabled,
  type NotificationPermission,
} from "../../notifications/model/notifications";
import {
  installPendingUpdate,
  readAppVersion,
  runUpdateFlow,
  type UpdaterSnapshot,
} from "../../../app/model/updater";

import { SkillsPage } from "../../skills/ui/SkillsPage";
import { PluginLibrary } from "../../plugins/ui/PluginLibrary";
import { PluginSignIn } from "../../plugins/ui/PluginSignIn";
import { McpSources } from "../../plugins/ui/McpSources";
import { WorktreesPage } from "../../source-control/ui/WorktreesPage";
import { ResearchSettingsPage } from "./ResearchSettings";
import { LocalModelsSettings } from "./LocalModelsSettings";
import {
  removeWorktree,
  type RemoveWorktree,
} from "../../source-control/model/worktrees";
import type { Session } from "../../sessions/model/session";

/**
 * The `data-setting-id` Settings should reveal when it opens: one of the ids in
 * `SETTINGS_INDEX`. Inbox integrations pass their provider id.
 */
export type SettingsAnchor = string;

type Props = {
  section: SettingsSectionId;
  /** Card to scroll to; the General page is too long to land at the top. */
  anchor?: SettingsAnchor | null;
  /** Project to focus when opening notification settings from a quick action. */
  notificationProjectPath?: string | null;
  /** Changes for each quick action, including repeated requests for one project. */
  notificationSettingsRequest?: number;
  recents?: RecentProject[];
  cwd: string;
  sessions: SessionSummary[];
  liveSessions?: Session[];
  onRemoveWorktree?: RemoveWorktree;
  onCheckWorktreeRemoval?: RemoveWorktree;
  onDeleteWorktreeSessions?: (
    sessionIds: readonly string[],
  ) => Promise<boolean>;
  besideRail?: boolean;
  onClose: () => void;
  /** Lets search jump to a setting that lives on another page. */
  onSelectSection?: (section: SettingsSectionId) => void;
  onOpenSession: (sessionId: string) => void;
  onArchiveSession: (sessionId: string, archived: boolean) => void;
  onDeleteSession: (sessionId: string) => void;
  onRestoreProject?: (path: string) => void;
  onDeleteProject?: (path: string) => void;
  onOpenWhatsNew: (version: string) => void;
  collapsedProjectRailMode?: CollapsedProjectRailMode;
  onCollapsedProjectRailModeChange?: (mode: CollapsedProjectRailMode) => void;
};

export function SettingsView({
  section: asked,
  anchor = null,
  notificationProjectPath = null,
  notificationSettingsRequest = 0,
  recents,
  cwd,
  sessions,
  liveSessions,
  onRemoveWorktree = removeWorktree,
  onCheckWorktreeRemoval,
  onDeleteWorktreeSessions,
  besideRail = false,
  onClose,
  onSelectSection,
  onOpenSession,
  onArchiveSession,
  onDeleteSession,
  onRestoreProject,
  onDeleteProject,
  onOpenWhatsNew,
  collapsedProjectRailMode,
  onCollapsedProjectRailModeChange,
}: Props) {
  // A page the phone leaves out (Keybindings, Providers...) opens General there.
  const section = shownSettingsSection(asked);
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const [revealed, setRevealed] = useState<string | null>(anchor);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const appearance = useAppearanceSettings(
    collapsedProjectRailMode,
    onCollapsedProjectRailModeChange,
  );

  useEffect(() => setRevealed(anchor), [anchor, notificationSettingsRequest]);

  // Section is a dependency so a search result on another page scrolls once
  // that page has mounted the row.
  useEffect(() => {
    if (!revealed) return;
    const scrollTarget = () => {
      if (!(revealed === "project-notifications" && notificationProjectPath)) {
        document
          .getElementById(settingDomId(revealed))
          ?.scrollIntoView?.({ block: "center" });
      }
    };
    scrollTarget();
    const raf = window.requestAnimationFrame(scrollTarget);
    const timer = window.setTimeout(() => setRevealed(null), 1800);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [revealed, section, notificationProjectPath, notificationSettingsRequest]);

  const onReveal = useCallback(
    (next: SettingsSectionId, settingId: string | null) => {
      if (next !== section) onSelectSection?.(next);
      setRevealed(settingId);
    },
    [onSelectSection, section],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };
    // Let dialogs and other Settings controls handle Escape first.
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div
      role="region"
      aria-label="Settings"
      data-app-settings
      className="flex min-h-0 min-w-0 flex-1 flex-col text-content"
    >
      <div
        className="flex h-10 shrink-0 select-none items-center border-b border-stroke"
        data-tauri-drag-region="deep"
      >
        {IS_MAC && !besideRail ? <div className="w-[78px] shrink-0" /> : null}
        {/* A phone's menu button for the sections (nothing on the desktop). */}
        <OverlayNav />
        <div className="flex min-w-0 flex-1 items-center gap-2 px-3 text-[13px]">
          <span className="shrink-0 text-content/45">Settings</span>
          <span aria-hidden className="shrink-0 text-content/25">
            /
          </span>
          <span className="min-w-0 truncate text-content">
            {settingsSectionLabel(section)}
          </span>
          {settingsSectionDescription(section) ? (
            <>
              <span aria-hidden className="shrink-0 text-content/25">
                |
              </span>
              <InfoTooltip text={settingsSectionDescription(section)} />
            </>
          ) : null}
        </div>
        <div
          className="flex shrink-0 items-center gap-1.5 pr-2"
          data-tauri-drag-region="false"
        >
          {section === "appearance" ? (
            <button
              type="button"
              aria-label="Restore defaults"
              title="Restore defaults"
              onClick={appearance.restoreDefaults}
              className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-[12px] text-content/50 hover:bg-content/10 hover:text-content"
            >
              <RotateCcw className="size-3.5" strokeWidth={1.75} />
              {/* A phone-width bar keeps the icon only, so the title has the room. */}
              <span className="max-sm:hidden">Restore defaults</span>
            </button>
          ) : null}
          {/* The phone's bar is too narrow for search beside the title
              (`platform/web/surface.ts` settings:search). */}
          {worksHere("settings:search") ? <SettingsSearch onReveal={onReveal} /> : null}
        </div>
        {IS_MAC ? null : <WindowControls />}
      </div>

      {section === "skills" ? (
        <SkillsPage key={cwd} cwd={cwd} />
      ) : section === "guards" ? (
        <GuardsPage />
      ) : section === "rules" ? (
        <RulesPage />
      ) : (
        <RevealedSetting.Provider value={revealed}>
          <div
            ref={lockOverscroll}
            className="@container/settings min-h-0 flex-1 overflow-y-auto overscroll-none"
          >
            <div className="mx-auto w-full max-w-5xl px-5 py-6 pb-16 @min-[560px]/settings:px-8 @min-[560px]/settings:py-8">
              {section === "dna" ? <DnaPage /> : null}
              {section === "general" ? (
                <GeneralPage onOpenWhatsNew={onOpenWhatsNew} />
              ) : null}
              {section === "plugins" ? (
                <SettingsTabs
                  label="Plugin sections"
                  tabs={[
                    {
                      id: "library",
                      label: "Plugins",
                      settingIds: ["plugins"],
                      content: <PluginLibrary />,
                    },
                    {
                      id: "sign-in",
                      label: "Sign in",
                      settingIds: ["plugin-sign-in"],
                      content: <PluginSignIn />,
                    },
                    {
                      id: "mcp-sources",
                      label: "MCP sources",
                      settingIds: ["mcp-sources"],
                      content: <McpSources />,
                    },
                  ]}
                />
              ) : null}
              {section === "appearance" ? (
                <AppearancePage appearance={appearance} />
              ) : null}
              {section === "agents" ? <AgentsPage /> : null}
              {section === "services" ? <ServicesPage /> : null}
              {section === "project-sites" ? <ProjectSitesPage /> : null}
              {section === "project-secrets" ? <ProjectSecretsPage /> : null}
              {section === "chat" ? (
                <ChatSection
                  cwd={cwd}
                  recents={recents}
                />
              ) : null}
              {section === "design" ? <DesignModelsSettings /> : null}
              {section === "research" ? <ResearchSettingsPage /> : null}
              {section === "voice" ? <VoicePage /> : null}
              {section === "local-models" ? <LocalModelsSettings /> : null}
              {section === "profile" ? <ProfilePage /> : null}
              {section === "phones" ? <PhonesPage /> : null}
              {section === "permissions" ? <PermissionsPage /> : null}
              {section === "account" ? <AccountPage /> : null}
              {section === "connectors" ? <ConnectorsPage /> : null}
              {section === "companies" ? (
                <CompaniesPage
                  onOpenConnectors={
                    isSettingsSectionShown("connectors")
                      ? () => onSelectSection?.("connectors")
                      : undefined
                  }
                />
              ) : null}
              {section === "team" ? <TeamSettingsPage /> : null}
              {section === "keybindings" ? <KeybindingsPage /> : null}
              {section === "providers" ? (
                <ProvidersPage cwd={cwd} recents={recents} />
              ) : null}
              {section === "worktrees" ? (
                <WorktreesSection
                  cwd={cwd}
                  recents={recents}
                  liveSessions={liveSessions}
                  onRemove={onRemoveWorktree}
                  onCheckRemove={onCheckWorktreeRemoval}
                  onDeleteSessions={onDeleteWorktreeSessions}
                />
              ) : null}
              {section === "inbox" ? (
                <InboxPage
                  cwd={cwd}
                  recents={recents}
                  notificationProjectPath={notificationProjectPath}
                  notificationSettingsRequest={notificationSettingsRequest}
                />
              ) : null}
              {section === "archive" ? (
                <ArchivePage
                  cwd={cwd}
                  sessions={sessions}
                  onOpenSession={onOpenSession}
                  onArchiveSession={onArchiveSession}
                  onDeleteSession={onDeleteSession}
                  onRestoreProject={onRestoreProject}
                  onDeleteProject={onDeleteProject}
                />
              ) : null}
            </div>
          </div>
        </RevealedSetting.Provider>
      )}
      <VoiceHelpBlob
        pageId={`settings/${section}`}
        variant="floating"
        onNavigateSetting={onReveal}
      />
    </div>
  );
}

/** Jumps to any setting by name, including ones on another page. */
function SettingsSearch({
  onReveal,
}: {
  onReveal: (section: SettingsSectionId, settingId: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const results = useMemo(() => searchSettings(query), [query]);
  const open = query.trim().length > 0;

  useEffect(() => setActive(0), [query]);

  const go = (result: SettingsSearchResult | undefined) => {
    if (!result) return;
    onReveal(result.section, result.settingId);
    setQuery("");
    input.current?.blur();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(results.length - 1, index + 1));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      go(results[active]);
    }
  };

  return (
    <div ref={root} className="relative shrink-0">
      <label className="flex h-7 w-48 items-center gap-2 rounded-md border border-content/10 px-2 text-content/45 focus-within:border-content/20">
        <Search className="size-3.5 shrink-0" strokeWidth={1.75} />
        <input
          ref={input}
          role="combobox"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Search settings"
          aria-label="Search settings"
          aria-expanded={open}
          aria-controls={listId}
          spellCheck={false}
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent text-[12px] text-content outline-none placeholder:text-content/35"
        />
        {query ? (
          <button
            type="button"
            aria-label="Clear settings search"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setQuery("");
              input.current?.focus();
            }}
            className="grid size-4 shrink-0 place-items-center rounded text-content/45 hover:text-content"
          >
            <X className="size-3" strokeWidth={2} />
          </button>
        ) : null}
      </label>
      {open ? (
        <Popover
          anchor={root}
          side="bottom"
          align="end"
          width={300}
          maxHeight={320}
          onDismiss={(reason) => {
            setQuery("");
            if (reason === "escape") input.current?.focus();
          }}
          id={listId}
          role="listbox"
          aria-label="Settings search results"
          className="overflow-y-auto overscroll-contain p-1"
        >
          {results.length === 0 ? (
            <p className="px-2 py-1.5 text-[12px] text-content/45">
              No matching settings
            </p>
          ) : (
            results.map((result, index) => (
              <button
                key={`${result.section}:${result.settingId ?? "*"}`}
                type="button"
                role="option"
                aria-selected={index === active}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActive(index)}
                onClick={() => go(result)}
                className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] ${
                  index === active
                    ? "bg-selection text-content"
                    : "text-content hover:bg-content/5"
                }`}
              >
                <span className="min-w-0 flex-1 truncate">{result.label}</span>
                <span className="shrink-0 text-[11px] text-content/40">
                  {result.settingId ? result.sectionLabel : "Page"}
                </span>
              </button>
            ))
          )}
        </Popover>
      ) : null}
    </div>
  );
}

function GeneralPage({
  onOpenWhatsNew,
}: {
  onOpenWhatsNew: (version: string) => void;
}) {
  const [soundsEnabled, setSoundsEnabled] = useState(loadSoundsEnabled);
  const [notificationsEnabled, setNotificationsEnabled] = useState(
    loadNotificationsEnabled,
  );
  const [notificationPermission, setNotificationPermission] =
    useState<NotificationPermission>(cachedNotificationPermission);
  const [notesEnabled, setNotesEnabled] = useState(loadNotesEnabled);
  const [liveAgentsEnabled, setLiveAgentsEnabled] = useState(
    loadLiveAgentsEnabled,
  );
  const [fileTabMode, setFileTabMode] = useState<FileTabMode>(loadFileTabMode);
  const [tabAnimationsEnabled, setTabAnimationsEnabled] = useState(
    loadTabAnimationsEnabled,
  );
  const [closeToTray, setCloseToTray] = useState(loadCloseToTray);
  const [quickComposerEnabled, setQuickComposerEnabled] = useState(
    loadQuickComposerEnabled,
  );
  const [quickComposerError, setQuickComposerError] = useState<string | null>(
    null,
  );
  const notificationVoice = useNotificationVoice();
  const [minimizeToBar, setMinimizeToBar] = useState(loadMinimizeToBar);
  const onMinimizeToBar = (next: boolean) => {
    saveMinimizeToBar(next);
    setMinimizeToBar(next);
  };
  // Whether Watchman starts with the computer (src-tauri/src/autostart.rs); null until read.
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [autostartError, setAutostartError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    invoke<boolean>("autostart_enabled").then(
      (on) => live && setAutostart(on),
      (error: unknown) => live && setAutostartError(String(error)),
    );
    return () => {
      live = false;
    };
  }, []);
  const onAutostart = (next: boolean) => {
    setAutostartError(null);
    invoke("autostart_set", { on: next }).then(
      () => {
        setAutostart(next);
        // The owner's choice: the launch setup (systemSetup.ts) never overrides it.
        saveAutostartChoice(next);
      },
      (error: unknown) => setAutostartError(String(error)),
    );
  };

  // The user may flip the switch in System Settings and come back: re-read
  // the OS state whenever the window regains focus while the toggle is on.
  useEffect(() => {
    if (!notificationsEnabled) return;
    const refresh = () => {
      void probeNotificationPermission().then(setNotificationPermission);
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [notificationsEnabled]);

  const onSoundsEnabled = (next: boolean) => {
    saveSoundsEnabled(next);
    setSoundsEnabled(next);
  };

  const onNotificationsEnabled = (next: boolean) => {
    saveNotificationsEnabled(next);
    setNotificationsEnabled(next);
    if (!next) return;
    void requestNotificationPermission().then(setNotificationPermission);
  };

  const onNotesEnabled = (next: boolean) => {
    saveNotesEnabled(next);
    setNotesEnabled(next);
  };

  const onQuickComposerEnabled = (next: boolean) => {
    saveQuickComposerEnabled(next);
    setQuickComposerEnabled(next);
    setQuickComposerError(null);
    void setQuickComposerShortcut(next).catch((error: unknown) => {
      // Another app already owns the combination. Leave the switch where the
      // user put it so the next launch tries again, but say why it is dead.
      setQuickComposerError(String(error));
    });
  };

  const onLiveAgentsEnabled = (next: boolean) => {
    saveLiveAgentsEnabled(next);
    setLiveAgentsEnabled(next);
  };

  const onFileTabMode = (next: FileTabMode) => {
    saveFileTabMode(next);
    setFileTabMode(next);
  };

  const onTabAnimationsEnabled = (next: boolean) => {
    saveTabAnimationsEnabled(next);
    setTabAnimationsEnabled(next);
  };

  const onCloseToTray = (next: boolean) => {
    saveCloseToTray(next);
    setCloseToTray(next);
  };

  return (
    <SettingsTabs
      label="General sections"
      tabs={[
        {
          id: "text",
          label: "Text",
          settingIds: ["font-size"],
          content: <FontSizeSetting />,
        },
        {
          id: "alerts",
          label: "Alerts",
          description: "How Watchman reaches you while you are looking somewhere else.",
          settingIds: [
            "sounds",
            "notifications",
            "spoken-notifications",
            "notification-voice",
          ],
          content: (
            <Group
              title="Alerts"
              description="How Watchman reaches you while you are looking somewhere else."
            >
              <Row
                id="sounds"
                label="Sounds"
                description="Short cues for project activity, finished turns, and available updates. Choose project notification categories in Inbox settings. Switches and Copy on a finished turn also play."
              >
                <Toggle
                  label="Sounds"
                  on={soundsEnabled}
                  onChange={onSoundsEnabled}
                />
              </Row>
              <Row
                id="notifications"
                label="Notifications"
                description="Notify when a reminder is due, or when an agent finishes or needs input in another session or while Watchman is in the background. Click the notification to open that session."
                status={
                  notificationsEnabled && notificationPermission === "denied" ? (
                    <NotificationsBlocked />
                  ) : notificationsEnabled && notificationPermission === "unsupported" ? (
                    "Not available on this platform"
                  ) : undefined
                }
              >
                <Toggle
                  label="Notifications"
                  on={notificationsEnabled}
                  onChange={onNotificationsEnabled}
                />
              </Row>
              <Row
                id="spoken-notifications"
                label="Spoken notifications"
                description="Say notifications out loud in their own voice: an agent finishing in another session, a question, an approval request, a decision, a proxy reply, inbox and PR activity, a reminder, an update. Only the main line is said. While a voice is in use (hands-free, or a reply being read), only the ping plays."
              >
                <Toggle
                  label="Spoken notifications"
                  on={notificationVoice.notifySpeak}
                  onChange={saveNotifySpeak}
                />
              </Row>
              <Row
                id="notification-voice"
                label="Notification voice"
                description="Who says notifications: the Incord engine's own voice or this computer's, apart from the one that reads replies."
              >
                <NotificationVoiceSetting />
              </Row>
            </Group>
          ),
        },
        {
          id: "workspace",
          label: "Workspace",
          description: "How project navigation and workspace tabs behave.",
          settingIds: [
            "file-tabs",
            "tab-animations",
            "notes",
            "autosave",
            "quick-composer",
            "working-agents",
            "autostart",
            "close-to-tray",
            "minimize-to-bar",
          ],
          content: (
            <Group
              title="Workspace"
              description="How project navigation and workspace tabs behave."
            >
              <Row
                id="file-tabs"
                label="File tabs"
                description="Open files beside the active chat, or give each file a normal tab in the top bar. Top-bar files can still be combined into split panes."
              >
                <Segmented
                  label="File tabs"
                  value={fileTabMode}
                  options={[
                    { value: "pane", label: "Beside chat" },
                    { value: "workspace", label: "Top bar" },
                  ]}
                  onChange={onFileTabMode}
                />
              </Row>
              <Row
                id="tab-animations"
                label="Tab animations"
                description="Animate tabs as they open and close. Turn this off for instant tab changes."
              >
                <Toggle
                  label="Tab animations"
                  on={tabAnimationsEnabled}
                  onChange={onTabAnimationsEnabled}
                />
              </Row>
              <Row
                id="notes"
                label="Notes"
                description="A global markdown notebook on the project rail. Save a finished turn from the transcript, then mention it later with @note or add it to chat."
              >
                <Toggle label="Notes" on={notesEnabled} onChange={onNotesEnabled} />
              </Row>
              <Row
                id="autosave"
                label="Autosave"
                description="Save edited files automatically. This used to be only in the Alt-key menu bar, which has been removed."
              >
                <AutosaveToggle />
              </Row>
              {IS_MAC && (
                <Row
                  id="quick-composer"
                  label="Quick composer"
                  description={`Press ${quickComposerShortcutLabel(loadQuickComposerShortcut())} in any app to float a prompt over it and start a session without switching to Watchman. Change the shortcut in Keybindings. Return starts it in the background; ⌘Return starts it and brings the session forward.`}
                  status={quickComposerError ?? undefined}
                >
                  <Toggle
                    label="Quick composer"
                    on={quickComposerEnabled}
                    onChange={onQuickComposerEnabled}
                  />
                </Row>
              )}
              <Row
                id="working-agents"
                label="Working agents"
                description="When two or more chats are in flight, a card on the project rail lists them so you can jump across projects. Finished turns stay until you open that session."
              >
                <Toggle
                  label="Working agents"
                  on={liveAgentsEnabled}
                  onChange={onLiveAgentsEnabled}
                />
              </Row>
              <Row
                id="autostart"
                label="Start with your computer"
                description="Open Watchman quietly when you sign in to this computer, so agents, reminders and your phone's link are back after a restart."
                status={autostartError ?? undefined}
              >
                <Toggle
                  label="Start with your computer"
                  on={autostart === true}
                  disabled={autostart === null}
                  onChange={onAutostart}
                />
              </Row>
              {IS_WIN && (
                <Row
                  id="close-to-tray"
                  label="Close to tray"
                  description="Closing a window hides it to the system tray instead of quitting, so running agents keep going. Reopen from the tray icon, and quit for real from its menu. Turn this off to have close end the window."
                >
                  <Toggle
                    label="Close to tray"
                    on={closeToTray}
                    onChange={onCloseToTray}
                  />
                </Row>
              )}
              <Row
                id="minimize-to-bar"
                label="Minimize to a floating bar"
                description="Minimizing hides Watchman into a small bar that floats on your screen, showing how many agents are working and a dot when one needs you. Click it to come back; drag its grip to move it."
              >
                <Toggle
                  label="Minimize to a floating bar"
                  on={minimizeToBar}
                  onChange={onMinimizeToBar}
                />
              </Row>
            </Group>
          ),
        },
        {
          id: "about",
          label: "About",
          settingIds: ["update", "social"],
          content: (
            <Group title="About">
              {isSettingShown("update") ? <UpdateRow onOpenWhatsNew={onOpenWhatsNew} /> : null}
              <Row
                id="social"
                label="Incord"
                description="News and releases from the team behind Watchman."
              >
                <SocialLinks />
              </Row>
            </Group>
          ),
        },
      ]}
    />
  );
}

function ChatSection({
  cwd,
  recents,
}: {
  cwd: string;
  recents?: RecentProject[];
}) {
  const pacedRevealOn = usePacedReveal();
  const readAttachmentsOn = useReadAttachmentsLocally();
  const openLinksInWatchman = useOpenLinksInWatchman();
  const [transcriptLayout, setTranscriptLayout] =
    useState<TranscriptLayout>(loadTranscriptLayout);
  const [transcriptAnchor, setTranscriptAnchor] =
    useState(loadTranscriptAnchor);
  const [followUpBehavior, setFollowUpBehavior] =
    useState<FollowUpBehavior>(loadFollowUpBehavior);
  const [modelControls, setModelControls] =
    useState<ModelControls>(loadModelControls);
  const [diffViewer, setDiffViewer] = useState<DiffViewer>(loadDiffViewer);
  const [formatOnSave, setFormatOnSave] = useState(loadFormatOnSave);
  const [composerRunner, setComposerRunner] = useState(loadComposerRunner);
  const [minibarPet, setMinibarPet] = useState(loadMinibarPet);
  const [barPetToggle, setBarPetToggle] = useState(() => loadMinibarButton("petToggle"));
  const [barGrip, setBarGrip] = useState(() => loadMinibarButton("grip"));
  const [chatAgentTools, setChatAgentTools] = useState(loadChatAgentTools);
  const [gridArcadeEnabled, setGridArcadeEnabled] = useState(
    loadGridArcadeEnabled,
  );

  useEffect(() => {
    const onAnchor = (event: Event) => {
      setTranscriptAnchor((event as CustomEvent<boolean>).detail === true);
    };
    window.addEventListener(TRANSCRIPT_ANCHOR_CHANGE_EVENT, onAnchor);
    return () => {
      window.removeEventListener(TRANSCRIPT_ANCHOR_CHANGE_EVENT, onAnchor);
    };
  }, []);

  const onTranscriptLayout = (next: TranscriptLayout) => {
    saveTranscriptLayout(next);
    setTranscriptLayout(next);
  };

  const onTranscriptAnchor = (next: boolean) => {
    saveTranscriptAnchor(next);
    setTranscriptAnchor(next);
  };

  const onFollowUpBehavior = (next: FollowUpBehavior) => {
    saveFollowUpBehavior(next);
    setFollowUpBehavior(next);
  };

  const onModelControls = (next: ModelControls) => {
    saveModelControls(next);
    setModelControls(next);
  };

  const onDiffViewer = (next: DiffViewer) => {
    saveDiffViewer(next);
    setDiffViewer(next);
  };

  const onFormatOnSave = (next: boolean) => {
    saveFormatOnSave(next);
    setFormatOnSave(next);
  };

  const onComposerRunner = (next: boolean) => {
    saveComposerRunner(next);
    setComposerRunner(next);
  };

  const onMinibarPet = (next: boolean) => {
    saveMinibarPet(next);
    setMinibarPet(next);
  };

  const onChatAgentTools = (next: boolean) => {
    saveChatAgentTools(next);
    setChatAgentTools(next);
  };

  const onGridArcadeEnabled = (next: boolean) => {
    saveGridArcadeEnabled(next);
    setGridArcadeEnabled(next);
  };

  return (
    <SettingsTabs
      label="Chat and Workspace sections"
      tabs={[
        {
          id: "transcript",
          label: "Transcript",
          description: "How a conversation reads as it grows.",
          settingIds: [
            "transcript-layout",
            "anchor-prompts",
            "paced-reveal",
            "read-attachments",
            "open-links",
          ],
          content: (
            <Group
              title="Transcript"
              description="How a conversation reads as it grows."
            >
              <Row
                id="transcript-layout"
                label="Transcript layout"
                description="Full width keeps user prompts as a spanning card. Chat aligns them to the right with a max width, like a messaging app."
              >
                <Segmented
                  label="Transcript layout"
                  value={transcriptLayout}
                  options={[
                    { value: "full", label: "Full width" },
                    { value: "chat", label: "Chat" },
                  ]}
                  onChange={onTranscriptLayout}
                />
              </Row>
              <Row
                id="anchor-prompts"
                label="Anchor prompts to top"
                description="When you send, the new prompt sits at the top of the transcript and the reply grows into the space below. Turn this off to keep the classic layout, with the latest message resting on the composer."
              >
                <Toggle
                  label="Anchor prompts to top"
                  on={transcriptAnchor}
                  onChange={onTranscriptAnchor}
                />
              </Row>
              <Row
                id="paced-reveal"
                label="Smooth text reveal"
                description="Reveal incoming bursts gradually. Turn this off to show received text immediately. This changes presentation timing, not processing speed."
              >
                <Toggle
                  label="Smooth text reveal"
                  on={pacedRevealOn}
                  onChange={savePacedReveal}
                />
              </Row>
              <Row
                id="read-attachments"
                label="Read attachments on this computer"
                description="Documents, images, video and audio you attach are read here first, and the AI gets their text instead of the file, which costs far fewer tokens. An image with no text in it still goes as a picture. Turn this off to send files as they are."
              >
                <Toggle
                  label="Read attachments on this computer"
                  on={readAttachmentsOn}
                  onChange={saveReadAttachmentsLocally}
                />
              </Row>
              <Row
                id="open-links"
                label="Open links in"
                description="Where a web link you click in a chat, a session or the terminal opens. Sign-in pages and email links always use the system."
              >
                <Segmented
                  label="Open links in"
                  value={openLinksInWatchman ? "watchman" : "system"}
                  options={[
                    { value: "watchman", label: "Watchman Browser" },
                    { value: "system", label: "System browser" },
                  ]}
                  onChange={(next) => saveOpenLinksInWatchman(next === "watchman")}
                />
              </Row>
            </Group>
          ),
        },
        {
          id: "chat",
          label: "Chat",
          description: "What the Chat window's AI can use to answer.",
          settingIds: ["chat-agent-tools", "chat-incord-tools"],
          content: (
            <Group
              title="Chat"
              description="What the Chat window's AI can use to answer."
            >
              <Row
                id="chat-agent-tools"
                label="Let the agent use its own tools"
                description="Claude, Codex and Antigravity search the web and read pages themselves to answer, as they do in sessions. Turn this off to have Watchman search on this computer and hand the agent what it found."
              >
                <Toggle
                  label="Let the agent use its own tools"
                  on={chatAgentTools}
                  onChange={onChatAgentTools}
                />
              </Row>
              <Row
                id="chat-incord-tools"
                label="Use Incord tools"
                description="Coming soon: the Incord agent's own tools, once it is ready. Until then this stays off and nothing changes."
              >
                <Toggle label="Use Incord tools" on={false} onChange={() => undefined} disabled />
              </Row>
            </Group>
          ),
        },
        {
          id: "composer",
          label: "Composer",
          description: "What the composer does with what you type.",
          settingIds: ["follow-up", "model-controls"],
          content: (
            <Group
              title="Composer"
              description="What the composer does with what you type."
            >
              <Row
                id="follow-up"
                label="Follow-up behavior"
                description="Queue follow-ups until the active turn finishes, or steer the active turn immediately."
              >
                <Segmented
                  label="Follow-up behavior"
                  value={followUpBehavior}
                  options={[
                    { value: "queue", label: "Queue" },
                    { value: "steer", label: "Steer" },
                  ]}
                  onChange={onFollowUpBehavior}
                />
              </Row>
              <Row
                id="model-controls"
                label="Model controls"
                description="Show model options beside the picker instead of inside the model menu."
              >
                <Segmented
                  label="Model controls"
                  value={modelControls}
                  options={[
                    { value: "menu", label: "Menu" },
                    { value: "beside", label: "Beside" },
                  ]}
                  onChange={onModelControls}
                />
              </Row>
            </Group>
          ),
        },
        {
          id: "editor",
          label: "Editor",
          description: "What happens when you save a file in the workspace editor.",
          settingIds: ["format-on-save", "diff-view"],
          content: (
            <>
              <Group
                title="Editor"
                description="What happens when you save a file in the workspace editor."
              >
                <Row
                  id="format-on-save"
                  label="Format on save"
                  description="Run Prettier on supported files before writing. Off keeps the text you typed, including quote style."
                >
                  <Toggle
                    label="Format on save"
                    on={formatOnSave}
                    onChange={onFormatOnSave}
                  />
                </Row>
                <Row
                  id="diff-view"
                  label="Diff view"
                  description="Editor keeps working-tree changes in the file. Unified stacks every changed file in one review, with sticky headers and collapsed unchanged lines."
                >
                  <Segmented
                    label="Diff view"
                    value={diffViewer}
                    options={[
                      { value: "editor", label: "Editor" },
                      { value: "unified", label: "Unified" },
                    ]}
                    onChange={onDiffViewer}
                  />
                </Row>
              </Group>
            </>
          ),
        },
        {
          id: "extras",
          label: "Extras",
          description: "Idle animation, and nothing else. Turn both off for a still workspace.",
          settingIds: [
            "composer-mascot",
            "minibar-pet",
            "minibar-pet-toggle",
            "minibar-grip",
            "empty-session-games",
          ],
          content: (
            <Group
              title="Extras"
              description="Idle animation, and nothing else. Turn both off for a still workspace."
            >
              <Row
                id="composer-mascot"
                label="Composer mascot"
                description="When a turn is running, the project mascot runs along the composer and sometimes grabs a coin. Press Space (or tap it on a phone) to play: jump the bugs for points while you wait."
              >
                <Toggle
                  label="Composer mascot"
                  on={composerRunner}
                  onChange={onComposerRunner}
                />
              </Row>
              <Row
                id="minibar-pet"
                label="Pet on the minimized bar"
                description="Your pet on top of the bar Watchman minimizes to, acting out what your agents are doing: thinking, working, waiting for you."
              >
                <Toggle label="Pet on the minimized bar" on={minibarPet} onChange={onMinibarPet} />
              </Row>
              <Row
                id="minibar-pet-toggle"
                label="Pet show/hide button on the bar"
                description="A small button on the minimized bar that shows or hides the pet right there."
              >
                <Toggle
                  label="Pet show/hide button on the bar"
                  on={barPetToggle}
                  onChange={(next) => {
                    saveMinibarButton("petToggle", next);
                    setBarPetToggle(next);
                  }}
                />
              </Row>
              <Row
                id="minibar-grip"
                label="Drag handle on the bar"
                description="The handle on the minimized bar's left that moves it. Hidden, the bar stays where it is."
              >
                <Toggle
                  label="Drag handle on the bar"
                  on={barGrip}
                  onChange={(next) => {
                    saveMinibarButton("grip", next);
                    setBarGrip(next);
                  }}
                />
              </Row>
              <Row
                id="empty-session-games"
                label="Empty session games"
                description="Pac-man and snake idle on the empty-session grid. Hover the band to take a rest and play whichever is on screen; Escape takes you back to work. Turn this off to keep the pane still."
              >
                <Toggle
                  label="Empty session games"
                  on={gridArcadeEnabled}
                  onChange={onGridArcadeEnabled}
                />
              </Row>
            </Group>
          ),
        },
        {
          id: "browser",
          label: "Browser",
          settingIds: ["browser-auto-snapshot"],
          content: (
            <BrowserSnapshotSettings
              cwd={cwd}
              recents={recents}
              card={BrowserSnapshotCard}
            />
          ),
        },
        {
          id: "session-log",
          label: "Session log",
          description: "Watchman keeps everything an agent says and is told in a chat, and sends it to memory.",
          settingIds: [
            "session-capture",
            "session-capture-send",
            "session-capture-keep",
          ],
          content: <SessionCaptureSetting />,
        },
      ]}
    />
  );
}

function UpdateRow({
  onOpenWhatsNew,
}: {
  onOpenWhatsNew: (version: string) => void;
}) {
  const [snapshot, setSnapshot] = useState<UpdaterSnapshot>({
    phase: "idle",
    currentVersion: "…",
  });

  useEffect(() => {
    let cancelled = false;
    void readAppVersion().then((currentVersion) => {
      if (cancelled) return;
      setSnapshot((current) => ({ ...current, currentVersion }));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const busy =
    snapshot.phase === "checking" || snapshot.phase === "downloading";
  const hasUpdate = snapshot.phase === "available";

  const onClick = async () => {
    if (busy) return;
    if (hasUpdate) {
      await installPendingUpdate(setSnapshot);
      return;
    }
    await runUpdateFlow(true, setSnapshot);
  };

  const status =
    snapshot.phase === "available"
      ? `Version ${snapshot.availableVersion} is available.`
      : snapshot.phase === "downloading"
        ? `Downloading${snapshot.progress != null ? ` ${snapshot.progress}%` : "…"}`
        : snapshot.phase === "checking"
          ? "Checking for updates…"
          : snapshot.phase === "current"
            ? "You're on the latest version."
            : snapshot.phase === "error"
              ? (snapshot.error ?? "Update check failed.")
              : "Watchman updates itself from the release feed.";

  return (
    <Row
      id="update"
      label={
        <span className="flex items-baseline gap-2">
          Version
          <span className="font-mono text-[12px] text-content/45">
            {snapshot.currentVersion}
          </span>
        </span>
      }
      description="Watchman updates itself from the release feed."
      status={snapshot.phase !== "idle" ? status : undefined}
    >
      <div className="flex items-center gap-2">
        <SecondaryButton
          onClick={() => onOpenWhatsNew(snapshot.currentVersion)}
          disabled={snapshot.currentVersion === "…"}
        >
          What's new
        </SecondaryButton>
        <SecondaryButton onClick={() => void onClick()} disabled={busy}>
          {busy ? (
            <Loader className="size-3.5 animate-spin" aria-hidden />
          ) : hasUpdate ? (
            <ArrowDownCircle className="size-3.5 text-accent" aria-hidden />
          ) : (
            <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden />
          )}
          {hasUpdate ? "Download" : "Check for updates"}
        </SecondaryButton>
      </div>
    </Row>
  );
}

type AppearanceSettings = ReturnType<typeof useAppearanceSettings>;

function useAppearanceSettings(
  controlledCollapsedProjectRailMode?: CollapsedProjectRailMode,
  onControlledCollapsedProjectRailModeChange?: (
    mode: CollapsedProjectRailMode,
  ) => void,
) {
  const [themePreference, setThemePreference] =
    useState<ThemePreference>(loadThemePreference);
  const [accentColor, setAccentColor] = useState(loadAccentColor);
  const [opacity, setOpacity] = useState(loadSidebarOpacity);
  const [blur, setBlur] = useState(loadSidebarBlur);
  const [themeHue, setThemeHue] = useState(loadThemeHue);
  const [themeSaturation, setThemeSaturation] = useState(loadThemeSaturation);
  const [themeDarkLightness, setThemeDarkLightness] = useState(
    loadThemeDarkLightness,
  );
  const [bodyGlass, setBodyGlass] = useState(loadBodyGlass);
  const [showExcludedFiles, setShowExcludedFiles] = useState(
    loadShowExcludedFiles,
  );
  const [chatBackgroundPath, setChatBackgroundPath] = useState(
    loadChatBackgroundPath,
  );
  const [chatBackgroundEmptyOpacity, setChatBackgroundEmptyOpacity] = useState(
    loadChatBackgroundEmptyOpacity,
  );
  const [chatBackgroundSessionOpacity, setChatBackgroundSessionOpacity] =
    useState(loadChatBackgroundSessionOpacity);
  const [chatBackgroundScope, setChatBackgroundScope] =
    useState<ChatBackgroundScope>(loadChatBackgroundScope);
  const [newThreadBackgroundEffect, setBackgroundEffect] =
    useState<NewThreadBackgroundEffect>(loadNewThreadBackgroundEffect);
  const [chatBackgroundBusy, setChatBackgroundBusy] = useState(false);
  const [chatBackgroundError, setChatBackgroundError] = useState<string | null>(
    null,
  );
  const [uiScale, setUiScale] = useState(loadUiScale);
  const [storedCollapsedProjectRailMode, setStoredCollapsedProjectRailMode] =
    useState<CollapsedProjectRailMode>(loadCollapsedProjectRailMode);
  const collapsedProjectRailMode =
    controlledCollapsedProjectRailMode ?? storedCollapsedProjectRailMode;

  useEffect(() => subscribeUiScale(() => setUiScale(loadUiScale())), []);

  const onThemePreference = useCallback((next: ThemePreference) => {
    applyThemePreference(next);
    saveThemePreference(next);
    setThemePreference(next);
  }, []);

  const onAccentColor = useCallback((value: string | null) => {
    const next = applyAccentColor(value);
    saveAccentColor(next);
    setAccentColor(next);
  }, []);

  const onOpacity = useCallback((percent: number) => {
    const next = applySidebarOpacity(percent / 100);
    saveSidebarOpacity(next);
    setOpacity(next);
  }, []);

  const onBlur = useCallback((radius: number) => {
    const next = applySidebarBlur(radius);
    saveSidebarBlur(next);
    setBlur(next);
  }, []);

  const onTint = useCallback((hue: number, saturation: number) => {
    const next = applyThemeTint(hue, saturation);
    saveThemeHue(next.hue);
    saveThemeSaturation(next.saturation);
    setThemeHue(next.hue);
    setThemeSaturation(next.saturation);
  }, []);

  const onDarkLightness = useCallback((value: number) => {
    const next = applyThemeDarkLightness(value);
    saveThemeDarkLightness(next);
    setThemeDarkLightness(next);
  }, []);

  const onBodyGlass = useCallback((next: boolean) => {
    applyBodyGlass(next);
    saveBodyGlass(next);
    setBodyGlass(next);
    if (IS_LINUX) syncNativeGlass();
  }, []);

  const onShowExcludedFiles = useCallback((next: boolean) => {
    saveShowExcludedFiles(next);
    setShowExcludedFiles(next);
  }, []);

  const onChooseChatBackground = useCallback(async () => {
    setChatBackgroundBusy(true);
    setChatBackgroundError(null);
    try {
      const path = await pickAndSaveChatBackground();
      if (!path) return;
      saveChatBackgroundPath(path);
      applyChatBackground(path);
      setChatBackgroundPath(path);
    } catch (error) {
      setChatBackgroundError(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setChatBackgroundBusy(false);
    }
  }, []);

  const onClearChatBackground = useCallback(async () => {
    setChatBackgroundBusy(true);
    setChatBackgroundError(null);
    try {
      await removeChatBackground();
      saveChatBackgroundPath(null);
      applyChatBackground(null);
      setChatBackgroundPath(null);
    } catch (error) {
      setChatBackgroundError(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setChatBackgroundBusy(false);
    }
  }, []);

  const onChatBackgroundEmptyOpacity = useCallback((percent: number) => {
    const next = applyChatBackgroundEmptyOpacity(percent / 100);
    saveChatBackgroundEmptyOpacity(next);
    setChatBackgroundEmptyOpacity(next);
  }, []);

  const onChatBackgroundSessionOpacity = useCallback((percent: number) => {
    const next = applyChatBackgroundSessionOpacity(percent / 100);
    saveChatBackgroundSessionOpacity(next);
    setChatBackgroundSessionOpacity(next);
  }, []);

  const onChatBackgroundScope = useCallback((next: ChatBackgroundScope) => {
    applyChatBackgroundScope(next);
    saveChatBackgroundScope(next);
    setChatBackgroundScope(next);
  }, []);

  const onNewThreadBackgroundEffect = useCallback(
    (next: NewThreadBackgroundEffect) => {
      setNewThreadBackgroundEffect(next);
      setBackgroundEffect(next);
    },
    [],
  );

  const onUiScale = useCallback((percent: number) => {
    const next = saveUiScale(percent / 100);
    setUiScale(next);
    void applyUiScale(next);
  }, []);

  const onCollapsedProjectRailMode = useCallback(
    (next: CollapsedProjectRailMode) => {
      saveCollapsedProjectRailMode(next);
      setStoredCollapsedProjectRailMode(next);
      onControlledCollapsedProjectRailModeChange?.(next);
    },
    [onControlledCollapsedProjectRailModeChange],
  );

  const restoreDefaults = useCallback(() => {
    onThemePreference(THEME_PREFERENCE_DEFAULT);
    onAccentColor(ACCENT_COLOR_DEFAULT);
    onOpacity(Math.round(SIDEBAR_OPACITY_DEFAULT * 100));
    onBlur(SIDEBAR_BLUR_DEFAULT);
    onTint(THEME_HUE_DEFAULT, THEME_SATURATION_DEFAULT);
    onDarkLightness(THEME_DARK_LIGHTNESS_DEFAULT);
    onBodyGlass(BODY_GLASS_DEFAULT);
    onShowExcludedFiles(SHOW_EXCLUDED_FILES_DEFAULT);
    onChatBackgroundEmptyOpacity(
      Math.round(CHAT_BACKGROUND_EMPTY_OPACITY_DEFAULT * 100),
    );
    onChatBackgroundSessionOpacity(
      Math.round(CHAT_BACKGROUND_SESSION_OPACITY_DEFAULT * 100),
    );
    onChatBackgroundScope(CHAT_BACKGROUND_SCOPE_DEFAULT);
    onNewThreadBackgroundEffect(NEW_THREAD_BACKGROUND_EFFECT_DEFAULT);
    if (chatBackgroundPath) void onClearChatBackground();
    onUiScale(Math.round(defaultUiScale() * 100));
    onCollapsedProjectRailMode(COLLAPSED_PROJECT_RAIL_MODE_DEFAULT);
    saveBackgroundDots(BACKGROUND_DOTS_DEFAULT);
  }, [
    chatBackgroundPath,
    onBlur,
    onBodyGlass,
    onChatBackgroundEmptyOpacity,
    onChatBackgroundSessionOpacity,
    onChatBackgroundScope,
    onNewThreadBackgroundEffect,
    onClearChatBackground,
    onAccentColor,
    onShowExcludedFiles,
    onThemePreference,
    onOpacity,
    onTint,
    onDarkLightness,
    onUiScale,
    onCollapsedProjectRailMode,
  ]);

  return {
    themePreference,
    accentColor,
    opacity,
    blur,
    themeHue,
    themeSaturation,
    themeDarkLightness,
    bodyGlass,
    showExcludedFiles,
    chatBackgroundPath,
    chatBackgroundEmptyOpacity,
    chatBackgroundSessionOpacity,
    chatBackgroundScope,
    newThreadBackgroundEffect,
    chatBackgroundBusy,
    chatBackgroundError,
    uiScale,
    collapsedProjectRailMode,
    onThemePreference,
    onAccentColor,
    onOpacity,
    onBlur,
    onTint,
    onDarkLightness,
    onBodyGlass,
    onShowExcludedFiles,
    onChooseChatBackground,
    onClearChatBackground,
    onChatBackgroundEmptyOpacity,
    onChatBackgroundSessionOpacity,
    onChatBackgroundScope,
    onNewThreadBackgroundEffect,
    onUiScale,
    onCollapsedProjectRailMode,
    restoreDefaults,
  };
}

function AppearancePage({ appearance }: { appearance: AppearanceSettings }) {
  const percent = Math.round(appearance.opacity * 100);
  const lightTheme = useColorScheme() === "light";
  const backgroundDots = useSyncExternalStore(
    subscribeBackgroundDots,
    loadBackgroundDots,
  );

  return (
    <SettingsTabs
      label="Appearance sections"
      tabs={[
        {
          id: "theme",
          label: "Theme",
          description: "Dark and light share the same tint, so the color settings below apply to both.",
          settingIds: ["theme", "accent-color", "pet", "background-dots"],
          content: (
            <Group
              title="Theme"
              description="Dark and light share the same tint, so the color settings below apply to both."
            >
              <Row
                id="theme"
                label="Theme"
                description="System follows the OS appearance."
              >
                <Segmented
                  label="Theme"
                  value={appearance.themePreference}
                  options={[
                    { value: "system", label: "System" },
                    { value: "dark", label: "Dark" },
                    { value: "light", label: "Light" },
                  ]}
                  onChange={appearance.onThemePreference}
                />
              </Row>
              <Row
                id="accent-color"
                label="Accent color"
                description="Used for the composer send button and your message bubbles."
              >
                <AccentColorPicker
                  value={appearance.accentColor}
                  onChange={appearance.onAccentColor}
                />
              </Row>
              <Row
                id="pet"
                label="Pet"
                description="Runs along the chat box while an agent works, keeps you company on breaks and helps with the code puzzle. More pets are on the way."
              >
                <PetPicker />
              </Row>
              <Row
                id="background-dots"
                label="Background dots"
                description="A faint grid of dots over the window in the accent color. Moving dots spring away from the pointer."
              >
                <Segmented
                  label="Background dots"
                  value={backgroundDots}
                  options={[
                    { value: "off", label: "Off" },
                    { value: "still", label: "Still" },
                    { value: "moving", label: "Moving" },
                  ]}
                  onChange={saveBackgroundDots}
                />
              </Row>
            </Group>
          ),
        },
        {
          id: "color",
          label: "Color",
          description: "Hue and saturation tint every surface. Lightness only moves the dark theme.",
          settingIds: ["hue", "saturation", "dark-lightness"],
          content: (
            <Group
              title="Color"
              description="Hue and saturation tint every surface. Lightness only moves the dark theme."
            >
              <Row
                id="hue"
                label="Hue"
                description="Base hue for accents and tinted surfaces."
              >
                <Slider
                  label="Hue"
                  value={appearance.themeHue}
                  display={`${appearance.themeHue}°`}
                  min={THEME_HUE_MIN}
                  max={THEME_HUE_MAX}
                  onChange={(value) =>
                    appearance.onTint(value, appearance.themeSaturation)
                  }
                />
              </Row>
              <Row
                id="saturation"
                label="Saturation"
                description="How strongly the hue tints the interface. Zero keeps it neutral."
              >
                <Slider
                  label="Saturation"
                  value={appearance.themeSaturation}
                  display={`${appearance.themeSaturation}%`}
                  min={THEME_SATURATION_MIN}
                  max={THEME_SATURATION_MAX}
                  onChange={(value) => appearance.onTint(appearance.themeHue, value)}
                />
              </Row>
              <Row
                id="dark-lightness"
                label="Dark-mode lightness"
                description={
                  lightTheme
                    ? "This only affects dark mode. Your dark-mode value is preserved."
                    : "Base brightness of the dark theme. Lower values are darker; zero is true black."
                }
              >
                <Slider
                  label="Dark-mode lightness"
                  value={appearance.themeDarkLightness}
                  display={`${appearance.themeDarkLightness}%`}
                  min={THEME_DARK_LIGHTNESS_MIN}
                  max={THEME_DARK_LIGHTNESS_MAX}
                  onChange={appearance.onDarkLightness}
                  disabled={lightTheme}
                />
              </Row>
            </Group>
          ),
        },
        {
          id: "translucency",
          label: "Translucency",
          description: "How much of the desktop shows through Watchman, in both themes. Blur costs more to composite the higher it goes.",
          settingIds: ["translucency", "sidebar-opacity", "blur", "main-pane-glass"],
          content: (
            <Group
              id="translucency"
              title="Translucency"
              description="How much of the desktop shows through Watchman, in both themes. Blur costs more to composite the higher it goes."
            >
              <Row
                id="sidebar-opacity"
                label="Sidebar opacity"
                description="Applies to the project rail and the other glass panes."
              >
                <Slider
                  label="Sidebar opacity"
                  value={percent}
                  display={`${percent}%`}
                  min={Math.round(SIDEBAR_OPACITY_MIN * 100)}
                  max={Math.round(SIDEBAR_OPACITY_MAX * 100)}
                  onChange={appearance.onOpacity}
                />
              </Row>
              <Row
                id="blur"
                label="Blur radius"
                description="Background blur behind the window."
              >
                <Slider
                  label="Blur radius"
                  value={appearance.blur}
                  display={String(appearance.blur)}
                  min={SIDEBAR_BLUR_MIN}
                  max={SIDEBAR_BLUR_MAX}
                  onChange={appearance.onBlur}
                />
              </Row>
              <Row
                id="main-pane-glass"
                label="Main pane glass"
                description="Extend the translucent treatment to the main pane behind sessions and editors."
              >
                <Toggle
                  label="Main pane glass"
                  on={appearance.bodyGlass}
                  onChange={appearance.onBodyGlass}
                />
              </Row>
            </Group>
          ),
        },
        {
          id: "background",
          label: "Background",
          description: "An image behind your chat panes. It stays on this device.",
          settingIds: ["chat-background"],
          content: <ChatBackgroundCard appearance={appearance} />,
        },
        {
          id: "layout",
          label: "Layout",
          settingIds: ["collapsed-project-rail", "interface-scale", "show-excluded-files"],
          content: (
            <Group title="Layout">
              <Row
                id="collapsed-project-rail"
                label="Collapsed project rail"
                description="Keep project navigation available as a compact icon rail, or hide the rail completely."
              >
                <Segmented
                  label="Collapsed project rail"
                  value={appearance.collapsedProjectRailMode}
                  options={[
                    { value: "compact", label: "Icon rail" },
                    { value: "hidden", label: "Hidden" },
                  ]}
                  onChange={appearance.onCollapsedProjectRailMode}
                />
              </Row>
              <Row
                id="interface-scale"
                label="Interface scale"
                description="Zoom the whole interface. You can also use Ctrl+=, Ctrl+-, and Ctrl+0 (Cmd on macOS)."
              >
                <Select
                  label="Interface scale"
                  value={String(Math.round(appearance.uiScale * 100))}
                  options={UI_SCALE_PERCENTS.map((percent) => ({
                    value: String(percent),
                    label: `${percent}%`,
                  }))}
                  onChange={(value) => appearance.onUiScale(Number(value))}
                />
              </Row>
              <Row
                id="show-excluded-files"
                label="Show excluded files"
                description="Show files and folders Git excludes, such as build output and dependencies, in the explorer."
              >
                <Toggle
                  label="Show excluded files"
                  on={appearance.showExcludedFiles}
                  onChange={appearance.onShowExcludedFiles}
                />
              </Row>
            </Group>
          ),
        },
      ]}
    />
  );
}

function ChatBackgroundCard({
  appearance,
}: {
  appearance: AppearanceSettings;
}) {
  const src = chatBackgroundSrc(appearance.chatBackgroundPath);
  const hasImage = Boolean(appearance.chatBackgroundPath && src);
  const emptyVisibility = Math.round(
    appearance.chatBackgroundEmptyOpacity * 100,
  );
  const sessionVisibility = Math.round(
    appearance.chatBackgroundSessionOpacity * 100,
  );
  const busy = appearance.chatBackgroundBusy;

  return (
    <Group
      id="chat-background"
      title="Chat background"
      description="An image behind your chat panes. It stays on this device."
    >
      <div className="border-b border-content/5 p-4 last:border-b-0">
        <div className="overflow-hidden rounded-lg border border-content/10">
          {hasImage ? (
            <div
              className={`relative h-36 ${appearance.newThreadBackgroundEffect === "gradient-blur" ? "bg-background-base" : ""}`}
            >
              {appearance.newThreadBackgroundEffect === "gradient-blur" ? (
                <GradientBlurBackground
                  className="gradient-blur-preview absolute inset-0"
                  style={{ opacity: appearance.chatBackgroundEmptyOpacity }}
                />
              ) : (
                <div
                  aria-hidden
                  className="chat-background-fade size-full bg-cover bg-center bg-no-repeat"
                  style={{
                    backgroundImage: "var(--chat-background-image)",
                    opacity: appearance.chatBackgroundEmptyOpacity,
                  }}
                />
              )}
              <span className="pointer-events-none absolute bottom-2 left-2 text-[11px] text-content/40">
                Empty chat preview at {emptyVisibility}%
              </span>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void appearance.onChooseChatBackground()}
              disabled={busy}
              className="flex h-36 w-full flex-col items-center justify-center gap-2 text-content/40 hover:bg-content/5 hover:text-content/70 disabled:cursor-default disabled:opacity-40"
            >
              {busy ? (
                <Loader className="size-5 animate-spin" aria-hidden />
              ) : (
                <ImagePlus className="size-5" aria-hidden />
              )}
              <span className="text-[12px]">Choose an image</span>
            </button>
          )}
        </div>
        {hasImage ? (
          <div className="mt-3 flex items-center justify-end gap-2">
            <SecondaryButton
              onClick={() => void appearance.onChooseChatBackground()}
              disabled={busy}
            >
              {busy ? (
                <Loader className="size-3.5 animate-spin" aria-hidden />
              ) : null}
              Change
            </SecondaryButton>
            <SecondaryButton
              onClick={() => void appearance.onClearChatBackground()}
              disabled={busy}
              danger
            >
              Remove
            </SecondaryButton>
          </div>
        ) : null}
        {appearance.chatBackgroundError ? (
          <p className="mt-2 text-[12px] text-red-400">
            {appearance.chatBackgroundError}
          </p>
        ) : null}
      </div>
      {hasImage ? (
        <>
          <Row
            label="Background effect"
            description={
              NEW_THREAD_BACKGROUND_EFFECT_DESCRIPTIONS[
                appearance.newThreadBackgroundEffect
              ]
            }
          >
            <Segmented
              label="Background effect"
              value={appearance.newThreadBackgroundEffect}
              options={NEW_THREAD_BACKGROUND_EFFECTS.map((effect) => ({
                value: effect,
                label: NEW_THREAD_BACKGROUND_EFFECT_LABELS[effect],
              }))}
              onChange={appearance.onNewThreadBackgroundEffect}
              optionIdPrefix="new-thread-background-effect"
            />
          </Row>
          <Row
            label="Show on"
            description="Empty sessions only, or every conversation."
          >
            <Segmented
              label="Show background on"
              value={appearance.chatBackgroundScope}
              options={[
                { value: "empty", label: "Empty only" },
                { value: "all", label: "All sessions" },
              ]}
              onChange={appearance.onChatBackgroundScope}
            />
          </Row>
          <Row
            label="Empty chat visibility"
            description="Background strength before a chat has messages."
          >
            <Slider
              label="Empty chat background visibility"
              value={emptyVisibility}
              display={`${emptyVisibility}%`}
              min={Math.round(CHAT_BACKGROUND_OPACITY_MIN * 100)}
              max={Math.round(CHAT_BACKGROUND_OPACITY_MAX * 100)}
              onChange={appearance.onChatBackgroundEmptyOpacity}
            />
          </Row>
          <Row
            label="Session visibility"
            description="Background strength once the conversation has messages."
          >
            <Slider
              label="Session background visibility"
              value={sessionVisibility}
              display={`${sessionVisibility}%`}
              min={Math.round(CHAT_BACKGROUND_OPACITY_MIN * 100)}
              max={Math.round(CHAT_BACKGROUND_OPACITY_MAX * 100)}
              onChange={appearance.onChatBackgroundSessionOpacity}
            />
          </Row>
        </>
      ) : null}
    </Group>
  );
}

type ShortcutModifier = "metaKey" | "ctrlKey" | "altKey" | "shiftKey";

function shortcutModifier(event: KeyboardEvent): ShortcutModifier | null {
  if (event.key === "Meta" || event.code.startsWith("Meta")) return "metaKey";
  if (event.key === "Control" || event.code.startsWith("Control"))
    return "ctrlKey";
  if (event.key === "Alt" || event.code.startsWith("Alt")) return "altKey";
  if (event.key === "Shift" || event.code.startsWith("Shift"))
    return "shiftKey";
  return null;
}

function ShortcutEditor({
  name,
  display,
  resetVisible,
  onApply,
  onDisable,
  onReset,
}: {
  name: string;
  display: string | null;
  resetVisible: boolean;
  onApply: (shortcut: string) => void | Promise<void>;
  onDisable: () => void | Promise<void>;
  onReset: () => void | Promise<void>;
}) {
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState("");
  const held = useRef({
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
  });

  const run = async (action: () => void | Promise<void>) => {
    setRecording(false);
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  };

  const beginRecording = () => {
    held.current = {
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    };
    setPreview("");
    setError(null);
    setRecording(true);
  };

  useEffect(() => {
    if (!recording) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const bare =
        !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
      // An unmodified Tab leaves the recorder instead of trapping focus.
      if (bare && event.code === "Tab") {
        setRecording(false);
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.code === "Escape") {
        setRecording(false);
        setError(null);
        return;
      }
      // Delete disables, but only on its own so Cmd+Delete still records.
      if (bare && (event.code === "Backspace" || event.code === "Delete")) {
        void run(onDisable);
        return;
      }
      const modifier = shortcutModifier(event);
      if (modifier) held.current[modifier] = true;
      const modifiers = {
        metaKey: event.metaKey || held.current.metaKey,
        ctrlKey: event.ctrlKey || held.current.ctrlKey,
        altKey: event.altKey || held.current.altKey,
        shiftKey: event.shiftKey || held.current.shiftKey,
      };
      setPreview(
        quickComposerShortcutPreview(
          modifiers,
          modifier ? undefined : event.code,
          event.key,
        ),
      );
      if (modifier) return;
      const next = shortcutFromKeyEvent({ ...modifiers, code: event.code });
      if (next) void run(() => onApply(next));
    };
    const onKeyUp = (event: KeyboardEvent) => {
      const modifier = shortcutModifier(event);
      if (!modifier) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      held.current[modifier] = false;
      const modifiers = {
        metaKey: event.metaKey || held.current.metaKey,
        ctrlKey: event.ctrlKey || held.current.ctrlKey,
        altKey: event.altKey || held.current.altKey,
        shiftKey: event.shiftKey || held.current.shiftKey,
      };
      modifiers[modifier] = false;
      setPreview(quickComposerShortcutPreview(modifiers));
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [onApply, onDisable, recording]);

  return (
    <div className="relative w-40 shrink-0">
      <div className="flex items-center gap-0.5">
        <input
          type="text"
          readOnly
          aria-label={`Change ${name} shortcut`}
          data-shortcut-recorder-active={recording ? "true" : undefined}
          aria-busy={busy || undefined}
          value={
            recording || busy ? preview || "Record…" : (display ?? "Disabled")
          }
          onFocus={beginRecording}
          onClick={beginRecording}
          onBlur={() => setRecording(false)}
          className={`h-6 w-28 shrink-0 truncate rounded-md border bg-transparent px-1.5 py-0 font-mono text-[11px] leading-none outline-none focus:border-accent ${
            busy ? "opacity-50" : ""
          } ${
            display === null
              ? "border-dashed border-content/15 text-content/35"
              : "border-content/15 text-content/80 hover:bg-content/10"
          }`}
        />
        {resetVisible ? (
          <button
            type="button"
            aria-label={`Reset ${name} shortcut`}
            disabled={busy}
            onClick={() => void run(onReset)}
            className="rounded-md px-1 py-1 text-content/35 hover:bg-content/10 hover:text-content disabled:opacity-50"
          >
            <RotateCcw className="size-3.5" />
          </button>
        ) : null}
      </div>
      {recording ? (
        <p
          className="pointer-events-none absolute top-1/2 right-full z-40 mr-3 -translate-y-1/2 text-[10px] whitespace-nowrap text-content/50"
          aria-live="polite"
        >
          Del disables · Esc cancels
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="absolute top-full left-0 z-40 mt-1.5 w-max max-w-64 rounded-md border border-content/10 bg-background-base/95 px-2 py-1 text-[11px] whitespace-nowrap text-red-400 shadow-lg"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}

function QuickComposerShortcutEditor() {
  const [shortcut, setShortcut] = useState(loadQuickComposerShortcut);
  const [enabled, setEnabled] = useState(loadQuickComposerEnabled);
  const apply = async (next: string) => {
    if (!isGlobalShortcut(next))
      throw new Error("Quick Composer needs ⌘ or Ctrl as a global hotkey");
    // Validate before the native call: a rejected chord must not leave the OS
    // holding a registered global hotkey that settings does not know about.
    validateKeybindingShortcut("App: Quick Composer", next);
    // Recording while the feature is off must not silently switch it back on.
    if (enabled) await setQuickComposerShortcut(true, next);
    saveQuickComposerShortcut(next);
    setShortcut(next);
  };
  const reset = async () => {
    // Reset restores the whole default state, including the enabled flag.
    validateKeybindingShortcut(
      "App: Quick Composer",
      QUICK_COMPOSER_DEFAULT_SHORTCUT,
    );
    await setQuickComposerShortcut(true, QUICK_COMPOSER_DEFAULT_SHORTCUT);
    saveQuickComposerEnabled(true);
    saveQuickComposerShortcut(QUICK_COMPOSER_DEFAULT_SHORTCUT);
    setShortcut(QUICK_COMPOSER_DEFAULT_SHORTCUT);
    setEnabled(true);
  };
  return (
    <ShortcutEditor
      name="quick composer"
      display={enabled ? quickComposerShortcutLabel(shortcut) : null}
      resetVisible={
        enabled !== true || shortcut !== QUICK_COMPOSER_DEFAULT_SHORTCUT
      }
      onApply={apply}
      onDisable={async () => {
        await setQuickComposerShortcut(false);
        saveQuickComposerEnabled(false);
        setEnabled(false);
      }}
      onReset={reset}
    />
  );
}

function KeybindingShortcutEditor({
  command,
  display,
  modified,
  onSave,
}: {
  command: string;
  display: string | null;
  modified: boolean;
  onSave: (
    command: string,
    override: KeybindingOverride,
  ) => void | Promise<void>;
}) {
  return (
    <ShortcutEditor
      name={command}
      display={display}
      resetVisible={modified}
      onApply={(shortcut) => onSave(command, { shortcut })}
      onDisable={() => onSave(command, { disabled: true })}
      onReset={() => onSave(command, {})}
    />
  );
}

function KeybindingsPage() {
  const [query, setQuery] = useState("");
  const [overrides, setOverrides] = useState(loadKeybindingOverrides);
  useEffect(
    () => subscribeKeybindings(() => setOverrides(loadKeybindingOverrides())),
    [],
  );
  const rows = useMemo(
    () => filterKeybindings(currentKeybindings(), query),
    [query, overrides],
  );

  const save = async (command: string, override: KeybindingOverride) => {
    const next = saveKeybindingOverride(command, override);
    if (IS_MAC) await invoke("keybindings_set_overrides", { overrides: next });
  };

  return (
    <Group
      title="Shortcuts"
      description="Click a shortcut to record new keys. Press Delete while recording to disable it."
      action={
        <div className="flex items-center gap-3">
          <span className="shrink-0 text-[12px] text-content/40 tabular-nums">
            {rows.length} {rows.length === 1 ? "binding" : "bindings"}
          </span>
          <label className="flex h-7 w-44 shrink-0 items-center gap-2 rounded-md border border-content/10 px-2 text-content/45 focus-within:border-content/20">
            <Search className="size-3.5 shrink-0" strokeWidth={1.75} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter"
              aria-label="Filter keybindings"
              spellCheck={false}
              autoComplete="off"
              className="min-w-0 flex-1 bg-transparent text-[12px] text-content outline-none placeholder:text-content/35"
            />
          </label>
        </div>
      }
    >
      <div className="flex items-center border-b border-stroke bg-content/5 px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-content/40">
        <span className="min-w-0 flex-1">Command</span>
        <span className="w-40 shrink-0">Keybinding</span>
        <span className="w-28 shrink-0">When</span>
      </div>
      {rows.length === 0 ? (
        <p className="px-4 py-3 text-[12px] text-content/45">
          No matching bindings
        </p>
      ) : (
        rows.map((row) => {
          const override = overrides[row.command];
          const disabled = override?.disabled === true;
          return (
            <div
              key={row.command}
              className="flex h-11 items-center border-b border-content/5 px-4 text-[12px] last:border-b-0"
            >
              <span
                className={`min-w-0 flex-1 truncate ${disabled ? "text-content/45" : ""}`}
              >
                {row.command}
              </span>
              {row.fixed ? (
                <span className="w-40 shrink-0">
                  <span className="inline-block h-6 w-28 truncate rounded-md border border-content/10 px-1.5 font-mono text-[11px] leading-6 text-content/60">
                    {row.keys}
                  </span>
                </span>
              ) : row.command === "App: Quick Composer" ? (
                <QuickComposerShortcutEditor />
              ) : (
                <KeybindingShortcutEditor
                  command={row.command}
                  display={disabled ? null : row.keys}
                  modified={Boolean(override)}
                  onSave={save}
                />
              )}
              <span className="w-28 shrink-0 font-mono text-[11px] text-content/40">
                {row.when}
              </span>
            </div>
          );
        })
      )}
    </Group>
  );
}

function useArchivedProjects(): ArchivedProject[] {
  const [items, setItems] = useState(loadArchivedProjects);
  useEffect(
    () => subscribeArchivedProjects(() => setItems(loadArchivedProjects())),
    [],
  );
  return items;
}

function archivedProjectLabel(path: string): string {
  return resolveTabGroupLabel(
    projectKey(path),
    loadTabGroupLabels(),
    projectName(path),
  );
}

function ArchivePage({
  cwd,
  sessions,
  onOpenSession,
  onArchiveSession,
  onDeleteSession,
  onRestoreProject,
  onDeleteProject,
}: {
  cwd: string;
  sessions: SessionSummary[];
  onOpenSession: (sessionId: string) => void;
  onArchiveSession: (sessionId: string, archived: boolean) => void;
  onDeleteSession: (sessionId: string) => void;
  onRestoreProject?: (path: string) => void;
  onDeleteProject?: (path: string) => void;
}) {
  const [filters, setFilters] = useState(loadSessionSidebarFilters);
  const [deleting, setDeleting] = useState<ArchivedProject | null>(null);
  const archivedProjects = useArchivedProjects();
  const archived = useMemo(
    () =>
      sessions
        .filter((session) => session.archived)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [sessions],
  );

  const onShowArchived = (showArchived: boolean) => {
    const next = { ...filters, showArchived };
    saveSessionSidebarFilters(next);
    setFilters(next);
  };

  return (
    <>
      <SettingsTabs
        label="Archive sections"
        tabs={[
          {
            id: "projects",
            label: "Projects",
            description: "Archive a project from the rail to keep its chats without listing it in the sidebar.",
            content: (
              <Group
                title="Archived projects"
                description="Archive a project from the rail to keep its chats without listing it in the sidebar."
              >
                {archivedProjects.length === 0 ? (
                  <p className="px-4 py-3.5 text-[12px] text-content/45">
                    No archived projects.
                  </p>
                ) : (
                  archivedProjects.map((project) => (
                    <div
                      key={project.path}
                      className="flex items-center gap-3 border-b border-content/5 px-4 py-2.5 last:border-b-0"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px]">
                          {archivedProjectLabel(project.path)}
                        </div>
                        <div className="truncate text-[11px] text-content/40">
                          {prettyCwd(project.path)}
                        </div>
                      </div>
                      {onRestoreProject ? (
                        <SecondaryButton onClick={() => onRestoreProject(project.path)}>
                          Restore
                        </SecondaryButton>
                      ) : null}
                      {onDeleteProject ? (
                        <SecondaryButton danger onClick={() => setDeleting(project)}>
                          Delete
                        </SecondaryButton>
                      ) : null}
                    </div>
                  ))
                )}
              </Group>
            ),
          },
          {
            id: "conversations",
            label: "Conversations",
            settingIds: ["show-archived"],
            content: (
              <Group
                title={
                  looksLikeProject(cwd)
                    ? `Archived in ${projectName(cwd)}`
                    : "Archived conversations"
                }
              >
                <Row
                  id="show-archived"
                  label="Show archived in the sidebar"
                  description="Keep archived conversations listed alongside the active ones."
                >
                  <Toggle
                    label="Show archived in the sidebar"
                    on={filters.showArchived}
                    onChange={onShowArchived}
                  />
                </Row>
                {!looksLikeProject(cwd) ? (
                  <p className="px-4 py-3.5 text-[12px] text-content/45">
                    Open a project to see its archived conversations.
                  </p>
                ) : archived.length === 0 ? (
                  <p className="px-4 py-3.5 text-[12px] text-content/45">
                    No archived conversations in this project.
                  </p>
                ) : (
                  archived.map((session) => (
                    <div
                      key={session.id}
                      className="flex items-center gap-3 border-b border-content/5 px-4 py-2.5 last:border-b-0"
                    >
                      <HarnessIcon
                        harness={session.harness}
                        className="size-3.5 shrink-0"
                      />
                      <button
                        type="button"
                        onClick={() => onOpenSession(session.id)}
                        className="min-w-0 flex-1 truncate text-left text-[13px] hover:text-content"
                      >
                        {sessionDisplayTitle(session.title, session.harness)}
                      </button>
                      <span className="shrink-0 text-[11px] text-content/35 tabular-nums">
                        {formatDate(session.updatedAt)}
                      </span>
                      <SecondaryButton
                        onClick={() => onArchiveSession(session.id, false)}
                      >
                        Unarchive
                      </SecondaryButton>
                      <SecondaryButton
                        danger
                        onClick={() => onDeleteSession(session.id)}
                      >
                        Delete
                      </SecondaryButton>
                    </div>
                  ))
                )}
              </Group>
            ),
          },
        ]}
      />

      {deleting ? (
        <RemoveProjectDialog
          name={archivedProjectLabel(deleting.path)}
          path={deleting.path}
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            onDeleteProject?.(deleting.path);
            setDeleting(null);
          }}
        />
      ) : null}
    </>
  );
}

function formatDate(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "";
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
    }).format(new Date(value));
  } catch {
    return "";
  }
}

/** The Browser card's frame, named by its `SETTINGS_INDEX` id here, where the settings page keeps its ids. */
function BrowserSnapshotCard(props: BrowserCardProps) {
  return <Group id="browser-auto-snapshot" {...props} />;
}

/**
 * The full session log (`src-tauri/src/session_capture.rs`): whether the desktop sends it to the
 * memory engine, and how long a finished chat's rows stay in Watchman once the engine holds them.
 * Saved in the desktop's database, so the sender follows them with no window open.
 */
function SessionCaptureSetting() {
  const [settings, setSettings] = useState<SessionCaptureSettings>(DEFAULT_SESSION_CAPTURE);
  useEffect(() => {
    let current = true;
    void loadSessionCaptureSettings().then((loaded) => {
      if (current) setSettings(loaded);
    });
    return () => {
      current = false;
    };
  }, []);
  const change = (next: SessionCaptureSettings) => {
    setSettings(next);
    void saveSessionCaptureSettings(next).then(setSettings);
  };
  const choices = KEEP_DAY_CHOICES.includes(settings.keepDays)
    ? KEEP_DAY_CHOICES
    : [...KEEP_DAY_CHOICES, settings.keepDays].sort((a, b) => a - b);
  return (
    <Group
      id="session-capture"
      title="Session log"
      description="Watchman keeps everything an agent says and is told in a chat, and sends it to memory."
    >
      <Row
        id="session-capture-send"
        label="Send the full session log to memory"
        description="Each chat's log goes to the memory engine as it grows, whether or not a window is open. Turned off, nothing is sent and nothing is deleted from Watchman's log."
      >
        <Toggle
          label="Send the full session log to memory"
          on={settings.send}
          onChange={(send) => change({ ...settings, send })}
        />
      </Row>
      <Row
        id="session-capture-keep"
        label="Keep the log in Watchman for"
        description="Once memory holds a chat's log embedded and complete, Watchman deletes its own copy after the chat has been idle this long. Closing a chat removes it at once. The chat you read in Watchman is not touched."
      >
        <Select
          label="Keep the log in Watchman for"
          value={String(settings.keepDays)}
          options={choices.map((days) => ({
            value: String(days),
            label: days === 1 ? "1 day" : `${days} days`,
          }))}
          onChange={(value) => change({ ...settings, keepDays: Number(value) })}
        />
      </Row>
    </Group>
  );
}

/**
 * Whether an agent's worktree goes once its work is in, alongside project worktree management.
 */
function WorktreesSection({
  cwd,
  recents,
  liveSessions,
  onRemove,
  onCheckRemove,
  onDeleteSessions,
}: ComponentProps<typeof WorktreesPage>) {
  return (
    <SettingsTabs
      label="Worktree sections"
      tabs={[
        {
          id: "worktrees",
          label: "Worktrees",
          content: (
            <WorktreesPage
              cwd={cwd}
              recents={recents}
              liveSessions={liveSessions}
              onRemove={onRemove}
              onCheckRemove={onCheckRemove}
              onDeleteSessions={onDeleteSessions}
            />
          ),
        },
        {
          id: "cleanup",
          label: "Cleanup",
          description: "Agents' worktrees are tidied away once their work is in.",
          settingIds: ["clean-finished-worktrees"],
          content: <FinishedWorktreesSetting />,
        },
      ]}
    />
  );
}

function FinishedWorktreesSetting() {
  const clean = useSyncExternalStore(
    subscribeCleanFinishedWorktrees,
    loadCleanFinishedWorktrees,
  );
  return (
    <Group
      title="Finished worktrees"
      description="Agents' worktrees are tidied away once their work is in."
    >
      <Row
        id="clean-finished-worktrees"
        label="Remove finished worktrees"
        description="An agent's worktree is removed once its work is in the project's checked-out branch (merged, squashed or cherry-picked), it has no uncommitted changes, and no conversation open here works in it. Worktrees another agent tool left in the project's .claude/worktrees folder go the same way once untouched for two hours. Worktrees you made yourself are never removed."
      >
        <Toggle
          label="Remove finished worktrees"
          on={clean}
          onChange={saveCleanFinishedWorktrees}
        />
      </Row>
    </Group>
  );
}

