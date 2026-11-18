// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useSyncExternalStore } from "react";

/*
 * The Chat replies being written right now, for the floating bar. Chat pages
 * are not sessions, so the bar counted none of them: a reply to "hi" left its
 * pet running and its label idle (the owner, 2026-10-29: "even I send chat hi,
 * same, no other action"). Set by `chat/ui/ChatPage.tsx` (every chat scope:
 * the Chat window, agents, companies) while a reply runs; read by
 * `useMinimizeToBar.ts`, which counts each one as an agent at work and shows
 * its pet saying "Done" once it ends.
 */

/** One reply in progress: `id` is "chat:<chat id>", so it never meets a session's. */
export type ChatReply = { id: string; title: string; doing: string };

let replies: readonly ChatReply[] = [];
const listeners = new Set<() => void>();

/** Mark chat `id`'s reply as at work (`reply`) or ended (`null`). */
export function setChatReply(id: string, reply: Omit<ChatReply, "id"> | null) {
  const current = replies.find((r) => r.id === id);
  if (reply ? current?.title === reply.title && current.doing === reply.doing : !current) return;
  const rest = replies.filter((r) => r.id !== id);
  replies = reply ? [...rest, { id, ...reply }] : rest;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * A chat page's reply on the bar while it runs: "Thinking" until its first
 * words, "Typing" while they stream, gone when it ends or the page unmounts.
 */
export function useReplyOnBar(chatId: string | null, title: string, busy: boolean, typing: boolean) {
  const doing = busy && chatId ? (typing ? "Typing" : "Thinking") : null;
  useEffect(() => {
    if (!chatId || !doing) return;
    const id = `chat:${chatId}`;
    setChatReply(id, { title: title || "Chat", doing });
    return () => setChatReply(id, null);
  }, [chatId, title, doing]);
}

/** The replies at work now; a new list only when one starts, changes or ends. */
export function useChatReplies(): readonly ChatReply[] {
  return useSyncExternalStore(subscribe, () => replies);
}
