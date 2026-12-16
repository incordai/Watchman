// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { worksHere } from "../../../platform/web/surface";
import { isPhoneMode } from "../../../app/mobile/phoneLayout";
import { Eye, EyeOff, RotateCcw } from "../../../shared/ui/icons";
import { saveMaskEmails, useMaskEmails } from "../model/displayPrefs";
import { InfoTooltip, RevealedSetting, settingDomId } from "./settingsControls";
import { WindowControls } from "../../../app/shell/WindowControls";
import { OverlayNav } from "../../../app/shell/TitleBar";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { IS_MAC } from "../../../platform/tauri/platform";
import type { RecentProject } from "../../projects/model/recents";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import {
  settingsSectionDescription,
  settingsSectionLabel,
  shownSettingsSection,
  type CollapsedProjectRailMode,
  type SettingsSectionId,
} from "../model/settings";
import { GuardsPage } from "../../memory/ui/GuardsPage";
import { RulesPage } from "../../memory/ui/RulesPage";
import { VoiceHelpBlob } from "../../voice-help/ui/VoiceHelpBlob";
import { SkillsPage } from "../../skills/ui/SkillsPage";
import {
  removeWorktree,
  type RemoveWorktree,
} from "../../source-control/model/worktrees";
import type { Session } from "../../sessions/model/session";
import { useAppearanceSettings } from "./useAppearanceSettings";
import { SettingsSearch } from "./SettingsSearch";
import { SettingsHeaderSlot } from "./settingsHeaderSlot";
import { renderWorkspaceSettingsSection } from "./SettingsWorkspaceSections";
import { renderIntegrationSettingsSection } from "./SettingsIntegrationSections";

/**
 * The `data-setting-id` Settings should reveal when it opens: one of the ids in
 * `SETTINGS_INDEX`. Inbox integrations pass their provider id.
 */
export type SettingsAnchor = string;

type Props = {
  section: SettingsSectionId;
  anchor?: SettingsAnchor | null;
  notificationProjectPath?: string | null;
  notificationSettingsRequest?: number;
  recents?: RecentProject[];
  cwd: string;
  sessions: SessionSummary[];
  liveSessions?: Session[];
  onRemoveWorktree?: RemoveWorktree;
  onCheckWorktreeRemoval?: RemoveWorktree;
  onDeleteWorktreeSessions?: (sessionIds: readonly string[]) => Promise<boolean>;
  besideRail?: boolean;
  onClose: () => void;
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

function useSettingsRevealAndEscape({
  anchor,
  section,
  notificationProjectPath,
  notificationSettingsRequest,
  onClose,
  onSelectSection,
}: {
  anchor: SettingsAnchor | null;
  section: SettingsSectionId;
  notificationProjectPath: string | null;
  notificationSettingsRequest: number;
  onClose: () => void;
  onSelectSection?: (section: SettingsSectionId) => void;
}) {
  const [revealed, setRevealed] = useState<string | null>(anchor);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => setRevealed(anchor), [anchor, notificationSettingsRequest]);

  useEffect(() => {
    if (!revealed) return;
    const scrollTarget = () => {
      if (!(revealed === "project-notifications" && notificationProjectPath)) {
        document.getElementById(settingDomId(revealed))?.scrollIntoView?.({ block: "center" });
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
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return { revealed, onReveal };
}

function SettingsHeaderBar({
  section,
  besideRail,
  onRestoreAppearanceDefaults,
  onReveal,
  setHeaderSlot,
}: {
  section: SettingsSectionId;
  besideRail: boolean;
  onRestoreAppearanceDefaults: () => void;
  onReveal: (section: SettingsSectionId, settingId: string | null) => void;
  setHeaderSlot: (el: HTMLDivElement | null) => void;
}) {
  const description = settingsSectionDescription(section);
  const masked = useMaskEmails();
  const phone = isPhoneMode();
  return (
    <div
      className="flex h-10 shrink-0 select-none items-center border-b border-stroke"
      data-tauri-drag-region="deep"
    >
      {IS_MAC && !besideRail ? <div className="w-[78px] shrink-0" /> : null}
      <OverlayNav />
      <div className="flex min-w-0 flex-1 items-center gap-2 px-3 text-[13px]">
        <span className="shrink-0 text-content/45">Settings</span>
        <span aria-hidden className="shrink-0 text-content/25">
          /
        </span>
        <span className="min-w-0 truncate text-content">{settingsSectionLabel(section)}</span>
        {description ? (
          <>
            <span aria-hidden className="shrink-0 text-content/25">
              |
            </span>
            <InfoTooltip text={description} />
          </>
        ) : null}
        <div
          ref={setHeaderSlot}
          data-settings-header-slot
          data-tauri-drag-region="false"
          className="flex min-w-0 items-center gap-1.5"
        />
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
            onClick={onRestoreAppearanceDefaults}
            className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-[12px] text-content/50 hover:bg-content/10 hover:text-content"
          >
            <RotateCcw className="size-3.5" strokeWidth={1.75} />
            <span className="max-sm:hidden">Reset</span>
          </button>
        ) : null}
        {phone ? (
          <button
            type="button"
            aria-label={masked ? "Show private details" : "Hide private details"}
            title={masked ? "Private details hidden — tap to show" : "Private details visible — tap to hide"}
            onClick={() => saveMaskEmails(!masked)}
            className={`grid size-7 shrink-0 place-items-center rounded-md transition-colors ${
              masked
                ? "text-content/65 hover:bg-content/10 hover:text-content"
                : "bg-accent/15 text-accent hover:bg-accent/20"
            }`}
          >
            {masked ? <EyeOff className="size-3.5" strokeWidth={1.75} /> : <Eye className="size-3.5" strokeWidth={1.75} />}
          </button>
        ) : null}
        {worksHere("settings:search") ? <SettingsSearch onReveal={onReveal} /> : null}
      </div>
      {IS_MAC ? null : <WindowControls />}
    </div>
  );
}

class SettingsSectionBoundary extends Component<
  { section: SettingsSectionId; children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidUpdate(prevProps: { section: SettingsSectionId }) {
    if (prevProps.section !== this.props.section && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <div role="alert" className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-[13px] text-content">
          <div className="font-semibold">Couldn&apos;t display this Settings section</div>
          <p className="mt-1 text-[12px] text-content/70">{this.state.error.message}</p>
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="mt-3 rounded-lg border border-content/15 px-3 py-1.5 text-[12px] text-content hover:bg-content/10"
          >
            Try again
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function SettingsView(props: Props) {
  const {
    section: asked, anchor = null, notificationProjectPath = null,
    notificationSettingsRequest = 0, recents, cwd, sessions, liveSessions,
    onRemoveWorktree = removeWorktree, onCheckWorktreeRemoval, onDeleteWorktreeSessions,
    besideRail = false, onClose, onSelectSection, onOpenSession, onArchiveSession,
    onDeleteSession, onRestoreProject, onDeleteProject, onOpenWhatsNew,
    collapsedProjectRailMode, onCollapsedProjectRailModeChange,
  } = props;
  const section = shownSettingsSection(asked);
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const appearance = useAppearanceSettings(collapsedProjectRailMode, onCollapsedProjectRailModeChange);
  const { revealed, onReveal } = useSettingsRevealAndEscape({
    anchor, section, notificationProjectPath, notificationSettingsRequest, onClose, onSelectSection,
  });
  const [headerSlot, setHeaderSlot] = useState<HTMLDivElement | null>(null);
  const [secretsProjectPath, setSecretsProjectPath] = useState<string | null>(null);
  const handleOpenProjectSecrets = useCallback(
    (folder: string) => {
      setSecretsProjectPath(folder);
      onSelectSection?.("project-secrets");
    },
    [onSelectSection],
  );
  const fullBleedPage =
    section === "skills" ? <SkillsPage key={cwd} cwd={cwd} /> :
    section === "guards" ? <GuardsPage cwd={cwd} /> :
    section === "rules" ? <RulesPage /> : null;

  return (
    <div role="region" aria-label="Settings" data-app-settings className="flex min-h-0 min-w-0 flex-1 flex-col text-content">
      <SettingsHeaderBar
        section={section}
        besideRail={besideRail}
        onRestoreAppearanceDefaults={appearance.restoreDefaults}
        onReveal={onReveal}
        setHeaderSlot={setHeaderSlot}
      />
      <SettingsHeaderSlot.Provider value={headerSlot}>
        <SettingsSectionBoundary section={section}>
          {fullBleedPage ?? (
            <RevealedSetting.Provider value={revealed}>
              <div ref={lockOverscroll} className="@container/settings min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-none">
                <div className="mx-auto w-full max-w-5xl px-4 py-5 pb-16 @min-[560px]/settings:px-8 @min-[560px]/settings:py-8">
                  {renderWorkspaceSettingsSection({
                    section, appearance, cwd, recents, sessions, liveSessions,
                    onRemoveWorktree, onCheckWorktreeRemoval, onDeleteWorktreeSessions,
                    onOpenSession, onArchiveSession, onDeleteSession,
                    onRestoreProject, onDeleteProject, onOpenWhatsNew,
                  }) ??
                    renderIntegrationSettingsSection({
                      section, cwd, recents, notificationProjectPath,
                      notificationSettingsRequest, onSelectSection,
                      secretsProjectPath,
                      onOpenProjectSecrets: handleOpenProjectSecrets,
                    })}
                </div>
              </div>
            </RevealedSetting.Provider>
          )}
        </SettingsSectionBoundary>
      </SettingsHeaderSlot.Provider>
      <VoiceHelpBlob pageId={`settings/${section}`} variant="floating" onNavigateSetting={onReveal} />
    </div>
  );
}
