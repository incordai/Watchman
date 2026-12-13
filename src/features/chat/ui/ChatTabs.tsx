// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useContext } from "react";
import { isPhoneMode } from "../../../app/mobile/phoneLayout";
import { X } from "../../../shared/ui/icons";
import { BrowserTabIcon } from "../../browser/ui/BrowserTabIcon";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import type { HarnessId } from "../../sessions/model/session";
import type { ChatTab } from "../model/chatTabs";
import { ChatBrowserBar } from "./chatTopBar";

/** Flat session-window tab styling matching `TitleTabItem.tsx`: subtle active fill, hover-only × close button. */
function tabButtonClass(on: boolean, phone: boolean): string {
  const room = phone ? "pr-9" : "pr-7";
  const tone = on
    ? "bg-selection text-content"
    : "text-content/50 hover:bg-content/5 hover:text-content";
  return `relative flex h-7.5 min-w-0 flex-1 cursor-default items-center gap-1.5 self-center rounded-md px-2 text-left text-[13px] ${room} ${tone}`;
}

/** One tab: flat title-bar style matching `TitleTabItem.tsx`, with hover-revealed × on desktop and middle-click close. */
function BarTab({
  title,
  on,
  icon,
  onShow,
  onClose,
}: {
  title: string;
  on: boolean;
  icon?: React.ReactNode;
  onShow: () => void;
  onClose: () => void;
}) {
  const phone = isPhoneMode();
  return (
    <div
      className={`group relative flex h-full cursor-default items-center self-stretch ${
        phone ? "min-w-[calc(50%-2px)] flex-1" : "w-56 min-w-28 shrink"
      }`}
      data-tauri-drag-region="false"
      onMouseDownCapture={(event) => {
        if (event.button === 1) event.preventDefault();
      }}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <button
        type="button"
        role="tab"
        aria-selected={on}
        title={title}
        data-tauri-drag-region="false"
        onClick={onShow}
        className={tabButtonClass(on, phone)}
      >
        {icon ? (
          <span className={`flex shrink-0 ${on ? "opacity-100" : "opacity-55"}`}>{icon}</span>
        ) : null}
        <span className="min-w-0 flex-1 truncate leading-tight">{title}</span>
      </button>
      <button
        type="button"
        aria-label={`Close ${title}`}
        title={`Close ${title}`}
        data-no-drag
        data-tauri-drag-region="false"
        onClick={(event) => {
          event.stopPropagation();
          onClose();
        }}
        className={`absolute right-1 top-1/2 grid -translate-y-1/2 cursor-default place-items-center rounded text-content/50 transition-opacity hover:bg-content/10 hover:text-content ${
          phone ? "size-7 opacity-100" : "size-5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
        }`}
      >
        <X className={phone ? "size-4" : "size-3"} strokeWidth={1.75} />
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
    <div
      role="tablist"
      aria-label="Open chats"
      className="scrollbar-none flex h-full min-w-0 flex-1 cursor-default items-center gap-0.5 overflow-x-auto overflow-y-hidden overscroll-none pl-1.5 pr-2.5 [scrollbar-width:none]"
      data-tauri-drag-region="false"
    >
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
