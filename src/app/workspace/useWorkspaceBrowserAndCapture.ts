// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef, type MutableRefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import {
  focusedFileTab,
  leafIds,
  newBrowserFile,
  newEditorWorkspaceTab,
  type WorkspaceTab,
} from "../../features/workspace/model/layout";
import type { TerminalMetaPatch } from "../../features/terminal/model/terminalTab";
import {
  closeChatTab,
  openInChat,
  opensInChat,
  patchChatTab,
  selectChatTab,
} from "../../features/browser/model/chatBrowserTabs";
import { isWebClient } from "../../platform/web/mode";
import { appLog } from "../../shared/appLog";
import { knownProjectPaths } from "../../features/projects/model/recents";
import {
  applyAddToChatRequest,
  openSessionForBrowserItem,
} from "../../features/sessions/model/addChatToWorkspace";
import {
  ADD_TO_CHAT_EVENT,
  requestAddToChat,
  textWithImagePaths,
  type AddToChatRequest,
} from "../../features/sessions/model/quoteDraft";
import {
  DESIGN_CAPTURE_EVENT,
  designCaptureForChat,
  type DesignCapture,
} from "../../features/browser/model/designCapture";
import {
  findWaitingBrowserTab,
  focusBrowserAddress,
  linkPlace,
  noteOpenedBrowserTab,
  OPEN_BROWSER_TAB_EVENT,
  openingOrigin,
  tabAddress,
  type OpenBrowserTab,
} from "../../features/browser/model/browserTabs";
import {
  boardPlacement,
  chatViewAfterOpening,
  findBoardTab,
  isBoardLink,
  onBoardOrigin,
  sameBoardPage,
  withBoardFileShown,
} from "../../features/browser/model/boardLook";
import type { Session } from "../../features/sessions/model/session";
import type { WorkspaceCoreState } from "./useWorkspaceCoreState";
import type { WorkspacePinAndNav } from "./useWorkspacePinAndNav";

function findBrowserSourceTab(tabs: WorkspaceTab[], browserTabId?: string) {
  if (!browserTabId) return undefined;
  return tabs.find((tab) =>
    tab.editorPanes.some((pane) =>
      pane.files.some((file) => file.id === browserTabId && file.browser),
    ),
  );
}

function findRecipientInTab(sourceTab: WorkspaceTab, sessions: Session[]) {
  const ids = leafIds(sourceTab.layout);
  return (
    sessions.find((s) => s.id === sourceTab.focusedId) ??
    sessions.find((s) => ids.includes(s.id))
  );
}

function handleAddToChatEvent(
  detail: AddToChatRequest | undefined,
  core: WorkspaceCoreState,
  nav: WorkspacePinAndNav,
  sessionDefaults: Session | undefined,
  pendingBrowserAttachments: MutableRefObject<Array<{ sessionId: string; paths: string[] }>>,
) {
  if (!detail || detail.sessionId) return;
  const paths = detail.imagePaths ?? [];
  if (!detail.text && paths.length === 0) return;

  const sourceTab = findBrowserSourceTab(core.tabsRef.current, detail.browserTabId);
  if (detail.browserTabId && !sourceTab) return;
  if (sourceTab) {
    const recipient = findRecipientInTab(sourceTab, core.sessionsRef.current);
    if (recipient) {
      requestAddToChat(detail.text, detail.mode, paths, { sessionId: recipient.id });
      return;
    }
  }
  const targetTab =
    sourceTab ?? core.tabsRef.current.find((tab) => tab.id === core.activeTabIdRef.current);
  const openSession = openSessionForBrowserItem({
    targetTab,
    tabs: core.tabsRef.current,
    sessions: core.sessionsRef.current,
    lastWorkedSessionId: core.lastWorkedSessionIdRef.current,
  });
  if (openSession) {
    requestAddToChat(detail.text, detail.mode, paths, { sessionId: openSession });
    return;
  }
  const result = applyAddToChatRequest({
    sessions: core.sessionsRef.current,
    tabs: core.tabsRef.current,
    activeTabId: sourceTab?.id ?? core.activeTabIdRef.current,
    projectCwd: core.projectCwdRef.current,
    fallbackCwd: sessionDefaults?.cwd,
    defaultRuntimeMode: sessionDefaults?.runtimeMode,
    text: sourceTab ? detail.text : textWithImagePaths(detail.text, paths),
    hasAttachment: Boolean(sourceTab && paths.length > 0),
    mode: detail.mode,
  });
  if (!result) return;
  if (sourceTab && paths.length > 0) {
    pendingBrowserAttachments.current.push({ sessionId: result.sessionId, paths });
  }
  core.sessionsRef.current = result.sessions;
  core.tabsRef.current = result.tabs;
  core.setSessions(result.sessions);
  core.setTabs(result.tabs);
  if (!sourceTab || sourceTab.id === core.activeTabIdRef.current) {
    nav.setActiveTabId(result.activeTabId);
    core.setProjectTerminalFocused(false);
    core.setComposerFocused(true);
  }
}

function useBrowserCaptureAndAddToChat(
  core: WorkspaceCoreState,
  nav: WorkspacePinAndNav,
  sessionDefaults: Session | undefined,
) {
  const pendingBrowserAttachments = useRef<Array<{ sessionId: string; paths: string[] }>>([]);
  useEffect(() => {
    const pending = pendingBrowserAttachments.current.splice(0);
    for (const { sessionId, paths } of pending) {
      requestAddToChat("", "plain", paths, { sessionId });
    }
  }, [core.sessions]);

  useEffect(() => {
    let disposed = false;
    const stops: Array<() => void> = [];
    const webview = getCurrentWebviewWindow();
    const keep = (pending: Promise<() => void>) =>
      void pending.then((unlisten) => {
        if (disposed) unlisten();
        else stops.push(unlisten);
      });
    keep(
      webview.listen<DesignCapture>(DESIGN_CAPTURE_EVENT, (event) => {
        const { text, imagePaths } = designCaptureForChat(event.payload);
        requestAddToChat(text, "plain", imagePaths);
      }),
    );
    keep(webview.listen("new_agent_terminal", () => core.setTerminalAgentDialogOpen(true)));
    return () => {
      disposed = true;
      stops.forEach((stop) => stop());
    };
  }, [core.setTerminalAgentDialogOpen]);

  useEffect(() => {
    const onEvent = (event: Event) =>
      handleAddToChatEvent(
        (event as CustomEvent<AddToChatRequest>).detail,
        core,
        nav,
        sessionDefaults,
        pendingBrowserAttachments,
      );
    window.addEventListener(ADD_TO_CHAT_EVENT, onEvent);
    return () => window.removeEventListener(ADD_TO_CHAT_EVENT, onEvent);
  }, [core, nav, sessionDefaults?.cwd, sessionDefaults?.runtimeMode]);
}

function reloadBoardTab(tabId: string, url: string) {
  void invoke("browser_agent_navigate", { id: tabId, url: tabAddress(url) }).catch(
    (reason: unknown) => appLog("browser.board_reload_failed", `${tabId} ${String(reason)}`),
  );
}

function openWorkspaceBrowserDestination(opts: {
  url: string;
  site: string;
  request?: string | null;
  place: ReturnType<typeof boardPlacement>;
  showPage: (went: "chat" | "workspace") => void;
  core: WorkspaceCoreState;
  nav: WorkspacePinAndNav;
}) {
  const { url, site, request, place, showPage, core, nav } = opts;
  const active = core.tabsRef.current.find((tab) => tab.id === core.activeTabIdRef.current);
  const shown = active ? focusedFileTab(active) : undefined;
  if (url && shown?.browser?.url === url) {
    showPage("workspace");
    appLog("link.placed", `${site} in=project shown tab=${shown.id}`);
    appLog("browser.tab_shown", `${shown.id} ${linkPlace(url)}`);
    if (request) noteOpenedBrowserTab(request, shown.id);
    return;
  }
  const waiting = url ? null : findWaitingBrowserTab(core.tabsRef.current, core.activeTabIdRef.current);
  if (waiting) {
    appLog("link.placed", `${site} in=project waiting tab=${waiting.fileId}`);
    appLog("browser.tab_waiting", waiting.fileId);
    if (waiting.tabId !== core.activeTabIdRef.current) {
      nav.activateTab(waiting.tabId, waiting.paneId, "workspace");
    }
    focusBrowserAddress(waiting.fileId);
    return;
  }
  const cwd = place.kind === "project" ? place.projectCwd : core.projectCwdRef.current;
  const file = newBrowserFile(url, cwd);
  const created = newEditorWorkspaceTab(file);
  nav.appendTab(created, cwd === "~" ? undefined : cwd);
  nav.activateTab(created.id, created.focusedId, "workspace");
  showPage("workspace");
  appLog("link.placed", `${site} in=project new tab=${file.id}`);
  appLog("browser.tab_new", `${file.id} ${url ? linkPlace(url) : "(no address: waiting for one)"}`);
  if (request) noteOpenedBrowserTab(request, file.id);
}

function shouldOpenInChatBrowser(
  place: ReturnType<typeof boardPlacement>,
  chatViewOpen: boolean,
  request?: string | null,
): boolean {
  if (place.kind === "chat") return true;
  if (place.kind !== "here") return false;
  return opensInChat(chatViewOpen, request ? openingOrigin(request) : null, Boolean(request));
}

function routeBrowserTabOpen(
  url: string,
  request: string | null | undefined,
  askerCwd: string | null | undefined,
  core: WorkspaceCoreState,
  nav: WorkspacePinAndNav,
) {
  const site = url ? linkPlace(url) : "(no address)";
  const place = boardPlacement(askerCwd, knownProjectPaths());
  const showPage = (went: "chat" | "workspace") => {
    const chatOpen = core.chatViewOpenRef.current;
    const open = chatViewAfterOpening({
      place,
      went,
      board: Boolean(url && isBoardLink(url)),
      chatOpen,
    });
    if (open !== chatOpen) {
      core.setChatViewOpen(open);
      appLog("link.view", `${site} chat=${open}`);
    }
  };
  const toChat = shouldOpenInChatBrowser(place, core.chatViewOpenRef.current, request);
  const chatHasBoard =
    toChat &&
    Boolean(url) &&
    core.chatBrowserRef.current.tabs.some(
      (tab) => tab.browser?.url && onBoardOrigin(tab.browser.url, url),
    );
  const board = url && !chatHasBoard ? findBoardTab(url, core.tabsRef.current) : null;
  if (board) {
    core.setTabs((prev) =>
      prev.map((tab) =>
        tab.id === board.tabId ? withBoardFileShown(tab, board.paneId, board.fileId) : tab,
      ),
    );
    nav.activateTab(board.tabId, board.paneId, "workspace");
    showPage("workspace");
    const reload = !sameBoardPage(board.url, url);
    if (reload) reloadBoardTab(board.fileId, url);
    appLog("link.placed", `${site} in=project board tab=${board.fileId} reload=${reload}`);
    if (request) noteOpenedBrowserTab(request, board.fileId);
    return;
  }
  if (toChat) {
    const opening = openInChat(core.chatBrowserRef.current, url, () =>
      newBrowserFile(url, core.projectCwdRef.current),
    );
    core.updateChatBrowser(() => opening.state);
    showPage("chat");
    appLog("link.placed", `${site} in=chat ${opening.how} tab=${opening.id}`);
    if (opening.how === "waiting") focusBrowserAddress(opening.id);
    if (opening.reload) reloadBoardTab(opening.id, url);
    if (request) noteOpenedBrowserTab(request, opening.id);
    return;
  }
  openWorkspaceBrowserDestination({ url, site, request, place, showPage, core, nav });
}

export function useWorkspaceBrowserAndCapture(
  core: WorkspaceCoreState,
  nav: WorkspacePinAndNav,
  sessionDefaults: Session | undefined,
) {
  useBrowserCaptureAndAddToChat(core, nav, sessionDefaults);

  const openBrowserTab = useCallback(
    (url: string, request?: string | null, askerCwd?: string | null) => {
      try {
        routeBrowserTabOpen(url, request, askerCwd, core, nav);
      } catch (reason) {
        const site = url ? linkPlace(url) : "(no address)";
        appLog("browser.tab_failed", `${site} ${String(reason)}`);
        throw reason;
      }
    },
    [core, nav],
  );

  const onSelectChatBrowserTab = useCallback(
    (id: string) => core.updateChatBrowser((state) => selectChatTab(state, id)),
    [core.updateChatBrowser],
  );
  const onCloseChatBrowserTab = useCallback(
    (id: string) => core.updateChatBrowser((state) => closeChatTab(state, id)),
    [core.updateChatBrowser],
  );
  const onLeaveChatBrowser = useCallback(
    () =>
      core.updateChatBrowser((state) =>
        state.active === null ? state : { ...state, active: null },
      ),
    [core.updateChatBrowser],
  );
  const onChatBrowserTabMeta = useCallback(
    (id: string, patch: TerminalMetaPatch) =>
      core.updateChatBrowser((state) => patchChatTab(state, id, patch)),
    [core.updateChatBrowser],
  );
  const openBrowserDialog = useCallback(() => {
    appLog("browser.icon_clicked");
    openBrowserTab("");
  }, [openBrowserTab]);

  const openBrowserTabRef = useRef(openBrowserTab);
  openBrowserTabRef.current = openBrowserTab;
  useEffect(() => {
    if (isWebClient()) return;
    const webview = getCurrentWebviewWindow();
    const stops = [
      webview.listen("open_browser", () => openBrowserTabRef.current("")),
      webview.listen<OpenBrowserTab>(OPEN_BROWSER_TAB_EVENT, ({ payload }) => {
        appLog("browser.open_event", payload.url ? linkPlace(payload.url) : "(no address)");
        openBrowserTabRef.current(payload.url, payload.request, payload.cwd);
      }),
    ];
    return () => stops.forEach((stop) => void stop.then((unlisten) => unlisten()));
  }, []);

  return {
    openBrowserDialog,
    onSelectChatBrowserTab,
    onCloseChatBrowserTab,
    onLeaveChatBrowser,
    onChatBrowserTabMeta,
  };
}

export type WorkspaceBrowserAndCapture = ReturnType<typeof useWorkspaceBrowserAndCapture>;
