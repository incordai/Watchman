// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState, type ComponentProps, type ReactNode } from "react";
import { ChatBrowserBar, ChatBrowserPage, ChatListHeaderActions, ChatTopBarActions, ChatTopBarSlot, type ChatBrowserBarState, type ChatPageActions } from "./chatTopBar";
import { OverlayNav } from "../../../app/shell/TitleBar";
import { WorkspaceTitleActions } from "../../../app/shell/TitleBarControls";
import { WindowControls } from "../../../app/shell/WindowControls";
import { IS_MAC } from "../../../platform/tauri/platform";
import { ChatPage } from "./ChatPage";

type Props = {
  besideRail?: boolean;
  compactRail?: boolean;
  onClose: () => void;
  onToggleSidebar?: () => void;
  /**
   * The session window's icons — Notes, Browser, Search, with no terminal — in the
   * chat's top bar too (the owner, 2026-10-28), the same component and the
   * same handlers `App.tsx` gives the workspace title bar.
   */
  titleActions?: ComponentProps<typeof WorkspaceTitleActions>;
  /**
   * The Chat page's Watchman Browser pages (`ChatBrowserPanel`): drawn by `ChatPage.tsx` in the
   * conversation's place while one is active, the chat list staying beside it.
   */
  browser?: ReactNode;
  /** Those pages' tabs, on the top bar with the chats (`ChatTabs.tsx`). */
  browserBar?: ChatBrowserBarState;
};

/** The Chat surface: the same window chrome as Memory, around the standalone chat. */
export function ChatView({
  besideRail = false,
  compactRail = false,
  onClose,
  onToggleSidebar,
  titleActions,
  browser,
  browserBar,
}: Props) {
  // Where the chat page puts its tabs (`chatTopBar.ts`).
  const [tabSlot, setTabSlot] = useState<HTMLDivElement | null>(null);
  // The page's Search chats and New chat, in the icon row after Notes.
  const [pageActions, setPageActions] = useState<ChatPageActions>({});
  const actions = {
    ...titleActions,
    onSearch: pageActions.onSearch ?? titleActions?.onSearch,
    onNew: pageActions.onNew,
    searchLabel: pageActions.onSearch ? "Search chats" : undefined,
    newLabel: "New chat",
  };
  // With the rail open the row heads the chat list, as a session's Workspace
  // header does; minimised, it stays in this bar (`chatTopBar.ts` ChatListHeaderActions).
  const inList = besideRail && !compactRail;
  return (
    <div
      role="region"
      aria-label="Chat"
      data-app-chat
      className="flex min-h-0 min-w-0 flex-1 flex-col text-content"
    >
      <div
        className="flex h-10 shrink-0 select-none items-center border-b border-stroke"
        data-tauri-drag-region="deep"
      >
        {IS_MAC && compactRail ? <div className="w-4 shrink-0" /> : null}
        {IS_MAC && !besideRail ? <div className="w-[78px] shrink-0" /> : null}
        {besideRail ? null : (
          <OverlayNav onBack={onClose} onToggleSidebar={onToggleSidebar} />
        )}
        <div ref={setTabSlot} data-chat-tab-slot className="flex min-w-0 flex-1 items-center self-stretch" />
        {inList ? null : <WorkspaceTitleActions {...actions} />}
        {IS_MAC ? null : <WindowControls />}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1">
        {/* Never hidden: a browser page takes the conversation's place inside the page, so the
            chat list stays where it is (`ChatPage.tsx`, `chatTopBar.ts` ChatBrowserPage). */}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <ChatTopBarSlot.Provider value={tabSlot}>
            <ChatTopBarActions.Provider value={setPageActions}>
              <ChatListHeaderActions.Provider value={inList ? actions : null}>
                <ChatBrowserBar.Provider value={browserBar ?? null}>
                  <ChatBrowserPage.Provider value={browser ?? null}>
                    <ChatPage />
                  </ChatBrowserPage.Provider>
                </ChatBrowserBar.Provider>
              </ChatListHeaderActions.Provider>
            </ChatTopBarActions.Provider>
          </ChatTopBarSlot.Provider>
        </main>
      </div>
    </div>
  );
}
