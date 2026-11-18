// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { FilePaneTab } from "../../workspace/model/layout";
import type { TerminalMetaPatch } from "../../terminal/model/terminalTab";
import { BrowserTabView } from "./BrowserTabView";

/**
 * The Chat page's Watchman Browser pages, filling the view in place of the chat while one of them
 * is the active tab, as a browser tab does in a session (the owner, 2026-11-06: not a second window
 * beside the chat). Their tabs are on the top bar with the chats (`chat/ui/ChatTabs.tsx`). A link
 * clicked in a chat, or the Open Browser icon, opens one here (`App.tsx` openBrowserTab). Every
 * page stays mounted, hidden while a chat, another tab or another page of the app is shown, so it
 * is kept; closing its tab closes it.
 */
export function ChatBrowserPanel({
  tabs,
  active,
  visible,
  onMetaChange,
}: {
  tabs: FilePaneTab[];
  /** The page filling the view, or null while a chat does. */
  active: string | null;
  /** The Chat page is the page shown: otherwise the native pages are hidden. */
  visible: boolean;
  onMetaChange: (id: string, patch: TerminalMetaPatch) => void;
}) {
  if (tabs.length === 0) return null;
  return (
    <div aria-label="Browser" data-chat-browser className={active === null ? "hidden" : "relative min-h-0 min-w-0 flex-1"}>
      {tabs.map((tab) => (
        <div key={tab.id} hidden={tab.id !== active} data-chat-browser-page={tab.id} className="absolute inset-0">
          <BrowserTabView
            id={tab.id}
            url={tab.browser?.url ?? ""}
            visible={visible && tab.id === active}
            onMetaChange={(patch) => onMetaChange(tab.id, patch)}
          />
        </div>
      ))}
    </div>
  );
}
