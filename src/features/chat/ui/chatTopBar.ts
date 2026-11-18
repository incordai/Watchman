// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { createContext, type ComponentProps, type ReactNode } from "react";
import type { WorkspaceTitleActions } from "../../../app/shell/TitleBarControls";
import type { FilePaneTab } from "../../workspace/model/layout";

/**
 * The space in the chat window's top bar (`ChatView.tsx`) that the chat page
 * draws its tabs into (`ChatPage.tsx` → `ChatTabs.tsx`, through a portal),
 * since the page owns the conversations and the bar sits above it. Null where
 * the page has no such bar (the agent and company chats, tests).
 */
export const ChatTopBarSlot = createContext<HTMLElement | null>(null);

/** The chat page's own Search and + for the top bar's icon row. */
export type ChatPageActions = { onSearch?: () => void; onNew?: () => void };

/**
 * How the chat page hands the top bar its Search chats and New chat, which sit
 * in the session window's icon row after Notes (`WorkspaceTitleActions`; the
 * owner, 2026-10-28), not beside the tabs. A no-op where there is no such bar.
 */
export const ChatTopBarActions = createContext<(actions: ChatPageActions) => void>(() => {});

/**
 * The icon row (Notes, Browser, Search, +) for the chat list's own
 * header, where a session's Workspace header holds it while the rail is open
 * (`app/shell/Sidebar.tsx` RailHeader; the owner, 2026-10-29: the same as the
 * session window). Null while the rail is minimised: then `ChatView.tsx` keeps
 * the row in the top bar, as `TitleBar.tsx` TitleBarTrailing does.
 */
export const ChatListHeaderActions = createContext<ComponentProps<typeof WorkspaceTitleActions> | null>(null);

/**
 * The Chat page's browser pages on the top bar (`ChatTabs.tsx`), from `App.tsx` through
 * `ChatView.tsx`. `active` is the page filling the view, or null while a chat does: `onLeave` puts
 * the chat back and keeps the pages open. Null where the page has no browser (agent chats, tests).
 */
export type ChatBrowserBarState = {
  tabs: FilePaneTab[];
  active: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onLeave: () => void;
};
export const ChatBrowserBar = createContext<ChatBrowserBarState | null>(null);

/**
 * Those pages themselves (`ChatBrowserPanel`, from `App.tsx` through `ChatView.tsx`), drawn by
 * `ChatPage.tsx` in the conversation's place, right of the chat list. The list and the top bar's
 * block over it stay as they are while a page is open (the owner, 2026-11-10, the third report:
 * hiding the whole page hid the list, and the bar's block over it, sized from the list, shrank to
 * nothing, so the tabs slid over to the left). Null where the page has no browser.
 */
export const ChatBrowserPage = createContext<ReactNode>(null);
