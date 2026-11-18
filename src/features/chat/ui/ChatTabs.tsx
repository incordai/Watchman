// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useContext } from "react";
import { X } from "../../../shared/ui/icons";
import { BrowserTabIcon } from "../../browser/ui/BrowserTabIcon";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import type { HarnessId } from "../../sessions/model/session";
import type { ChatTab } from "../model/chatTabs";
import { ChatBrowserBar } from "./chatTopBar";

/** How a tab looks on the top bar, the same as a session's (`SurfaceTabs.tsx`). */
const tabClass = (on: boolean) =>
  `flex h-7.5 w-56 min-w-28 shrink items-center rounded-md text-[13px] ${
    on ? "bg-selection text-content" : "text-content/50 hover:bg-content/5 hover:text-content"
  }`;

/** One tab: what opens it, and its ×. A chat and a browser page differ only in what they show. */
function BarTab({ title, on, icon, onShow, onClose }: { title: string; on: boolean; icon?: React.ReactNode; onShow: () => void; onClose: () => void }) {
  return (
    <div className={tabClass(on)}>
      <button
        type="button"
        role="tab"
        aria-selected={on}
        title={title}
        onClick={onShow}
        className="flex h-full min-w-0 flex-1 cursor-default items-center gap-1.5 px-2 text-left"
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{title}</span>
      </button>
      <button
        type="button"
        aria-label={`Close ${title}`}
        title={`Close ${title}`}
        onClick={onClose}
        className="mr-1 grid size-5 shrink-0 cursor-default place-items-center rounded text-content/45 hover:bg-content/10 hover:text-content"
      >
        <X className="size-3" strokeWidth={2} />
      </button>
    </div>
  );
}

/**
 * The chat page's top bar: its open conversations, then its browser pages, each a tab as in the
 * session window (the owner, 2026-10-28 and 2026-11-06: a page opens here and fills the view, not
 * in a second window beside the chat). Clicking a chat tab only switches the conversation, and
 * never opens the side menu. New chat and Search chats are in the bar's icon row after Notes
 * (`ChatView.tsx`, `chatTopBar.ts`). Chat tabs live in `ChatPage.tsx` (`model/chatTabs.ts`), and
 * browser tabs in `App.tsx` (`browser/model/chatBrowserTabs.ts`), through `ChatBrowserBar`.
 */
export function ChatTabs({
  tabs,
  shown,
  titleOf,
  harnessOf,
  onShow,
  onClose,
}: {
  tabs: readonly ChatTab[];
  shown: ChatTab;
  titleOf: (id: string) => string;
  /** The AI answering in this tab, shown as a session tab shows its agent. Null: the proxy or the team. */
  harnessOf: (tab: ChatTab) => HarnessId | null;
  onShow: (tab: ChatTab) => void;
  onClose: (tab: ChatTab) => void;
}) {
  const browser = useContext(ChatBrowserBar);
  const browsing = !!browser && browser.active !== null;
  return (
    <div role="tablist" aria-label="Open chats" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto px-1 [scrollbar-width:none]" data-tauri-drag-region="false">
      {tabs.map((tab) => {
        const harness = harnessOf(tab);
        return (
        <BarTab
          key={tab ?? "new"}
          title={tab === null ? "New chat" : titleOf(tab) || "Chat"}
          on={tab === shown && !browsing}
          icon={harness ? <HarnessIcon harness={harness} className="size-3.5 shrink-0" /> : undefined}
          onShow={() => {
            // A browser page was filling the view: going to a chat puts the chat back.
            browser?.onLeave();
            onShow(tab);
          }}
          onClose={() => onClose(tab)}
        />
        );
      })}
      {browser?.tabs.map((tab) => (
        <BarTab
          key={tab.id}
          title={tab.path || "New tab"}
          on={tab.id === browser.active}
          icon={<BrowserTabIcon url={tab.browser?.url ?? ""} />}
          onShow={() => browser.onSelect(tab.id)}
          onClose={() => browser.onClose(tab.id)}
        />
      ))}
    </div>
  );
}
