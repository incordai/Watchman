import { createContext } from "react";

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
