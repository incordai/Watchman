// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ReactNode } from "react";
import { DnaPage } from "../../dna/ui/DnaPage";
import { SettingsTabs } from "./settingsControls";
import { PluginLibrary } from "../../plugins/ui/PluginLibrary";
import { PluginSignIn } from "../../plugins/ui/PluginSignIn";
import { McpSources } from "../../plugins/ui/McpSources";
import { GeneralPage } from "./SettingsGeneralPage";
import { AppearancePage } from "./SettingsAppearancePage";
import { ChatSection } from "./SettingsChatPage";
import { KeybindingsPage } from "./SettingsKeybindingsPage";
import { ArchivePage, WorktreesSection } from "./SettingsArchiveAndWorktrees";
import type { AppearanceSettings } from "./useAppearanceSettings";
import type { RecentProject } from "../../projects/model/recents";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import type { Session } from "../../sessions/model/session";
import type { RemoveWorktree } from "../../source-control/model/worktrees";
import type { SettingsSectionId } from "../model/settings";

export type WorkspaceSectionProps = {
  section: SettingsSectionId;
  appearance: AppearanceSettings;
  cwd: string;
  recents?: RecentProject[];
  sessions: SessionSummary[];
  liveSessions?: Session[];
  onRemoveWorktree: RemoveWorktree;
  onCheckWorktreeRemoval?: RemoveWorktree;
  onDeleteWorktreeSessions?: (sessionIds: readonly string[]) => Promise<boolean>;
  onOpenSession: (sessionId: string) => void;
  onArchiveSession: (sessionId: string, archived: boolean) => void;
  onDeleteSession: (sessionId: string) => void;
  onRestoreProject?: (path: string) => void;
  onDeleteProject?: (path: string) => void;
  onOpenWhatsNew: (version: string) => void;
};

export function renderWorkspaceSettingsSection(props: WorkspaceSectionProps): ReactNode {
  switch (props.section) {
    case "dna":
      return <DnaPage />;
    case "general":
      return <GeneralPage onOpenWhatsNew={props.onOpenWhatsNew} />;
    case "plugins":
      return (
        <SettingsTabs
          label="Plugin sections"
          tabs={[
            { id: "library", label: "Plugins", description: "Installed plugins and extensions.", settingIds: ["plugins"], content: <PluginLibrary /> },
            { id: "sign-in", label: "Auth", description: "Sign in to plugin services.", settingIds: ["plugin-sign-in"], content: <PluginSignIn /> },
            { id: "mcp-sources", label: "MCP", description: "Model Context Protocol server sources.", settingIds: ["mcp-sources"], content: <McpSources /> },
          ]}
        />
      );
    case "appearance":
      return <AppearancePage appearance={props.appearance} />;
    case "chat":
      return <ChatSection cwd={props.cwd} recents={props.recents} />;
    case "keybindings":
      return <KeybindingsPage />;
    case "worktrees":
      return (
        <WorktreesSection
          cwd={props.cwd}
          recents={props.recents}
          liveSessions={props.liveSessions}
          onRemove={props.onRemoveWorktree}
          onCheckRemove={props.onCheckWorktreeRemoval}
          onDeleteSessions={props.onDeleteWorktreeSessions}
        />
      );
    case "archive":
      return (
        <ArchivePage
          cwd={props.cwd}
          sessions={props.sessions}
          onOpenSession={props.onOpenSession}
          onArchiveSession={props.onArchiveSession}
          onDeleteSession={props.onDeleteSession}
          onRestoreProject={props.onRestoreProject}
          onDeleteProject={props.onDeleteProject}
        />
      );
    default:
      return null;
  }
}
