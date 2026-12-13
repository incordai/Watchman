// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Attachment } from "../../sessions/model/session";

export interface QueuedChatMessage {
  id: string;
  chatId: string;
  text: string;
  attached: readonly Attachment[];
  queuedAt: number;
}

export const PENDING_CHAT_QUEUE_KEY = "__pending__";

export function createQueuedChatMessage(
  chatId: string | null,
  text: string,
  attached: readonly Attachment[] = [],
  now = Date.now(),
): QueuedChatMessage {
  return {
    id: `q${now.toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    chatId: chatId ?? PENDING_CHAT_QUEUE_KEY,
    text,
    attached: [...attached],
    queuedAt: now,
  };
}

export function enqueueChatMessage(
  queue: readonly QueuedChatMessage[],
  item: QueuedChatMessage,
): QueuedChatMessage[] {
  return [...queue, item];
}

export function queuedForChat(
  queue: readonly QueuedChatMessage[],
  chatId: string | null,
): QueuedChatMessage[] {
  const key = chatId ?? PENDING_CHAT_QUEUE_KEY;
  return queue.filter((m) => m.chatId === key);
}

export function popNextQueuedMessage(
  queue: readonly QueuedChatMessage[],
  chatId: string | null,
  editingId?: string | null,
): { head: QueuedChatMessage | null; rest: QueuedChatMessage[] } {
  const key = chatId ?? PENDING_CHAT_QUEUE_KEY;
  const idx = queue.findIndex((m) => m.chatId === key || m.chatId === PENDING_CHAT_QUEUE_KEY);
  if (idx === -1) return { head: null, rest: [...queue] };
  const candidate = queue[idx]!;
  if (editingId && candidate.id === editingId) {
    return { head: null, rest: [...queue] };
  }
  const rest = [...queue.slice(0, idx), ...queue.slice(idx + 1)];
  return { head: candidate, rest };
}

export function removeQueuedChatMessage(
  queue: readonly QueuedChatMessage[],
  id: string,
): QueuedChatMessage[] {
  return queue.filter((m) => m.id !== id);
}

export function updateQueuedChatMessage(
  queue: readonly QueuedChatMessage[],
  id: string,
  text: string,
): QueuedChatMessage[] {
  const clean = text.trim();
  if (!clean) return queue.filter((m) => m.id !== id);
  return queue.map((m) => (m.id === id ? { ...m, text: clean } : m));
}
