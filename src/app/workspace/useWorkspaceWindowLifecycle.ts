// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useLayoutEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { IS_MAC } from "../../platform/tauri/platform";
import { syncDockBadge } from "../../features/notifications/model/dockBadge";
import { setWindowFocused } from "../../features/notifications/model/notifications";
import { loadCloseToTray } from "../../features/settings/model/settings";
import {
  closeBusyWindow,
  closeCurrentWindow,
  hasInFlightSessions,
  hideCurrentWindow,
  persistLiveTranscripts,
  persistQuitState,
  setQuitWorkspace,
} from "../model/appLifecycle";
import type { WorkspaceCoreState } from "./useWorkspaceCoreState";
import type { WorkspacePinAndNav } from "./useWorkspacePinAndNav";

function canAutoFocusComposerOnWindowFocus(core: WorkspaceCoreState): boolean {
  if (document.activeElement !== document.body) return false;
  if (core.projectTerminalFocusedRef.current || core.settingsOpenRef.current) return false;
  if (core.searchViewOpenRef.current || core.inboxViewOpenRef.current) return false;
  if (core.notesViewOpenRef.current || core.automationsViewOpenRef.current) return false;
  if (core.memoryViewOpenRef.current || core.networkViewOpenRef.current) return false;
  return !(
    core.chatViewOpenRef.current ||
    core.designViewOpenRef.current ||
    core.spaceViewOpenRef.current
  );
}

export function useWorkspaceWindowLifecycle(
  core: WorkspaceCoreState,
  nav: WorkspacePinAndNav,
  flushHarnessEvents: () => void,
) {
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void getCurrentWindow()
      .onFocusChanged(({ payload: focused }) => {
        setWindowFocused(focused);
        if (!focused) return;
        flushHarnessEvents();
        syncDockBadge(core.sessionsRef.current);
        if (canAutoFocusComposerOnWindowFocus(core)) {
          core.setComposerFocused(true);
          core.setComposerFocusToken((token) => token + 1);
        }
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => {
      unlisten?.();
    };
  }, [core, flushHarnessEvents]);

  useEffect(() => {
    const onVisible = () => flushHarnessEvents();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [flushHarnessEvents]);

  useLayoutEffect(() => {
    flushHarnessEvents();
  }, [
    core.activeTabId,
    core.inboxViewOpen,
    core.inboxAskPortal?.sessionId,
    core.searchViewOpen,
    core.notesViewOpen,
    core.automationsViewOpen,
    core.settingsOpen,
    flushHarnessEvents,
  ]);

  useEffect(() => {
    let unlistenClose: (() => void) | undefined;
    const releaseQuit = setQuitWorkspace(
      () => core.sessionsRef.current,
      () => core.tabsRef.current,
      () => core.activeTabIdRef.current,
      () => core.projectCwdRef.current,
      () => core.projectTerminalsRef.current,
      nav.readProjectReturnMemory,
      flushHarnessEvents,
      () => core.lastDockSideRef.current,
      nav.keepWorkspaceTab,
    );
    void getCurrentWindow()
      .onCloseRequested((event) => {
        event.preventDefault();
        const toTray = loadCloseToTray();
        if (hasInFlightSessions(core.sessionsRef.current)) {
          flushHarnessEvents();
          if (!toTray && !IS_MAC) {
            void closeBusyWindow();
            return;
          }
          void persistLiveTranscripts(core.sessionsRef.current);
          void hideCurrentWindow();
          return;
        }
        void persistQuitState(
          core.sessionsRef.current,
          core.tabsRef.current,
          core.activeTabIdRef.current,
          core.projectCwdRef.current,
          nav.readProjectReturnMemory(),
          "unload",
          core.projectTerminalsRef.current,
          core.lastDockSideRef.current ?? undefined,
          nav.keepWorkspaceTab,
        ).finally(() => {
          void (toTray ? hideCurrentWindow() : closeCurrentWindow());
        });
      })
      .then((fn) => {
        unlistenClose = fn;
      });
    return () => {
      releaseQuit();
      unlistenClose?.();
    };
  }, [core, flushHarnessEvents, nav.keepWorkspaceTab, nav.readProjectReturnMemory]);

  useEffect(() => {
    void invoke("set_traffic_lights_visible", { visible: true }).catch(() => {});
  }, []);
}
