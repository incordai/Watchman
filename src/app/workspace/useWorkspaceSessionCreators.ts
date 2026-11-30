// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback } from "react";
import { message } from "@tauri-apps/plugin-dialog";
import {
  chooseSessionAccount,
  updateSessionState,
} from "../model/sessionState";
import { isBlankSession } from "../../features/projects/model/projectReturn";
import type { WorktreeFocus } from "../../features/source-control/model/worktreeFocus";
import {
  leafIds,
  newTab,
  splitPane,
  type SplitDir,
  type WorkspaceTab,
} from "../../features/workspace/model/layout";
import { releaseNotesForVersion } from "../model/releaseNotes";
import { newWorkspaceSession } from "../model/newWorkspaceSession";
import { sameProjectPath } from "../../features/projects/model/recents";
import {
  defaultProviderAccountId,
  selectProviderAccount,
  type ProviderAccountProvider,
} from "../../features/providers/model/providerAccounts";
import {
  newDefaultSession,
  newSession,
  type Session,
} from "../../features/sessions/model/session";
import type { WorkspaceCoreState } from "./useWorkspaceCoreState";
import type { WorkspacePinAndNav } from "./useWorkspacePinAndNav";

function hideAllChromeViews(core: WorkspaceCoreState) {
  core.setSearchViewOpen(false);
  core.setInboxViewOpen(false);
  core.setNotesViewOpen(false);
  core.setAutomationsViewOpen(false);
  core.setMemoryViewOpen(false);
  core.setNetworkViewOpen(false);
  core.setChatViewOpen(false);
  core.setDesignViewOpen(false);
  core.setSpaceSelection(null);
}

function useAccountAndWhatsNewCallbacks(
  core: WorkspaceCoreState,
  nav: WorkspacePinAndNav,
  activeId: string | undefined,
) {
  const onSelectSessionProviderAccount = useCallback(
    (
      sessionId: string,
      provider: ProviderAccountProvider,
      accountId: string,
    ) => {
      const current = core.sessionsRef.current.find((s) => s.id === sessionId);
      if (!current) return;
      if (current.harness !== provider) {
        selectProviderAccount(provider, current.cwd, accountId);
        return;
      }
      const currentId =
        current.providerAccountId ?? defaultProviderAccountId(provider);
      if (currentId === accountId && current.providerAccountId === accountId) {
        return;
      }
      if (current.usageLimit && !current.busy) {
        void core.usageLimitAccountChangeRef.current?.(current.id, accountId);
        return;
      }
      if (!current.busy) {
        chooseSessionAccount(
          core.sessionsRef,
          core.setSessions,
          current.id,
          accountId,
        );
        return;
      }
      const session = {
        ...newSession(
          current.harness,
          current.cwd,
          current.model,
          current.runtimeMode,
          current.modelSettings,
        ),
        providerAccountId: accountId,
      };
      const tab = newTab(session.id);
      updateSessionState(core.sessionsRef, core.setSessions, (sessions) => [
        ...sessions,
        session,
      ]);
      nav.appendTab(tab, current.cwd);
      nav.setActiveTabId(tab.id);
      core.setComposerFocused(true);
    },
    [core, nav],
  );

  const onSelectProviderAccount = useCallback(
    (provider: ProviderAccountProvider, accountId: string) => {
      if (!activeId) return;
      onSelectSessionProviderAccount(activeId, provider, accountId);
    },
    [activeId, onSelectSessionProviderAccount],
  );

  const onOpenWhatsNew = useCallback(
    (version: string) => {
      const document = releaseNotesForVersion(version);
      if (!document) {
        void message("Release notes for this version are not available in this build.", {
          title: "Watchman",
        });
        return;
      }
      core.setWhatsNewVersion(document.source.version);
    },
    [core.setWhatsNewVersion],
  );

  return {
    onSelectProviderAccount,
    onSelectSessionProviderAccount,
    onOpenWhatsNew,
  };
}

export function useWorkspaceSessionCreators(opts: {
  core: WorkspaceCoreState;
  nav: WorkspacePinAndNav;
  active: Session | undefined;
  activeTab: WorkspaceTab | undefined;
  sessionDefaults: Session | undefined;
  sidebarCwd: string;
}) {
  const { core, nav, active, activeTab, sessionDefaults, sidebarCwd } = opts;
  const accountAndWhatsNew = useAccountAndWhatsNewCallbacks(core, nav, active?.id);

  const createWorkspaceTab = useCallback(
    (cwd: string, focus?: WorktreeFocus) => {
      const session = {
        ...newDefaultSession(cwd, sessionDefaults?.runtimeMode),
        ...(focus && !sameProjectPath(focus.path, cwd)
          ? { worktreeCwd: focus.path, branch: focus.branch ?? undefined }
          : {}),
      };
      const tab = newTab(session.id);
      core.setSessions((prev) => [...prev, session]);
      nav.appendTab(tab, cwd);
      return tab.id;
    },
    [core.setSessions, nav.appendTab, sessionDefaults?.runtimeMode],
  );
  nav.createTabRef.current = createWorkspaceTab;

  const onNew = useCallback(() => {
    hideAllChromeViews(core);
    const session = newWorkspaceSession(sidebarCwd, sessionDefaults?.runtimeMode);
    const tab = newTab(session.id);
    core.setSessions((prev) => [...prev, session]);
    nav.appendTab(tab, sidebarCwd);
    nav.setActiveTabId(tab.id);
    core.setComposerFocused(true);
    return session.id;
  }, [core, nav, sessionDefaults?.runtimeMode, sidebarCwd]);

  const startSessionIn = useCallback(
    (cwd: string) => {
      hideAllChromeViews(core);
      const blank = core.sessionsRef.current.find(
        (s) => sameProjectPath(s.cwd, cwd) && isBlankSession(s),
      );
      const open = blank
        ? core.tabsRef.current.find((tab) => leafIds(tab.layout).includes(blank.id))
        : undefined;
      if (blank && open) {
        nav.activateTab(open.id, blank.id);
        core.setComposerFocused(true);
        return;
      }
      const session = newDefaultSession(cwd, sessionDefaults?.runtimeMode);
      const tab = newTab(session.id);
      core.setSessions((prev) => [...prev, session]);
      nav.appendTab(tab);
      nav.setActiveTabId(tab.id);
      core.setComposerFocused(true);
    },
    [core, nav, sessionDefaults?.runtimeMode],
  );

  const onNewProject = useCallback(() => startSessionIn("~"), [startSessionIn]);

  const onSplit = useCallback(
    (dir: SplitDir) => {
      if (!activeTab) return;
      const session = newDefaultSession(
        sessionDefaults?.cwd ?? core.projectCwd,
        sessionDefaults?.runtimeMode,
      );
      core.setSessions((prev) => [...prev, session]);
      core.setTabs((prev) =>
        prev.map((t) =>
          t.id === activeTab.id
            ? { ...t, layout: splitPane(t.layout, t.focusedId, dir, session.id), focusedId: session.id }
            : t,
        ),
      );
      core.setComposerFocused(true);
    },
    [activeTab, core, sessionDefaults?.cwd, sessionDefaults?.runtimeMode],
  );

  return {
    ...accountAndWhatsNew,
    createWorkspaceTab,
    onNew,
    startSessionIn,
    onNewProject,
    onSplit,
  };
}

export type WorkspaceSessionCreators = ReturnType<typeof useWorkspaceSessionCreators>;
