import { createContext } from "react";

/**
 * The space in the chat window's top bar (`ChatView.tsx`) that the chat page
 * draws its tabs into (`ChatPage.tsx` → `ChatTabs.tsx`, through a portal),
 * since the page owns the conversations and the bar sits above it. Null where
 * the page has no such bar (the agent and company chats, tests).
 */
export const ChatTopBarSlot = createContext<HTMLElement | null>(null);
