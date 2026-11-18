// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import type { ChatMessage, ChatThread } from "./chatStore";

/*
 * A Chat conversation, live on every device, both ways.
 *
 * Each device keeps its own chat list and saved a chat to memory only once
 * its reply was done; another device read memory only when its Chat page
 * opened. So a chat sent from the phone never showed on the desktop while it
 * ran, nor the desktop's on the phone. Now the page running a reply pushes the
 * chat, the reply's text included as it streams, at most every
 * CHAT_STREAM_EVERY_MS and once more when it ends (`usePushChat`), through
 * Rust: the window's command `chat_stream_push`, which a phone's bridge
 * carries as `chats.push` (`platform/web/bridge.ts`, `src-tauri/src/chats_live.rs`).
 * Every other page hears it as CHAT_STREAM (runtime topic "chats") and merges
 * it in (`useReceiveChats`, `mergeChat`). A page only pushes a chat it runs,
 * so what it receives is never sent back.
 *
 * Wired in `ui/ChatPage.tsx`. Sibling: `app/mobile/sessionStream.ts`, a coding
 * session's running turn, desktop to phone.
 */

export const CHAT_STREAM = "watchman:chat-stream";
/** Below `chats_live.rs` MAX_CHAT_BYTES, so a push is never refused for size. */
export const CHAT_STREAM_MAX_BYTES = 192 * 1024;
const CHAT_STREAM_MESSAGES = 40;
const CHAT_STREAM_TEXT_CHARS = 32_000;
const CHAT_STREAM_EVERY_MS = 300;

/** This page, so it skips what it pushed itself. */
export const CHAT_ORIGIN = `page-${Math.random().toString(36).slice(2, 12)}`;

/**
 * A chat as pushed: which chat list it belongs to (`chatStore` key) rides
 * along, and `deleted` when it was deleted rather than changed.
 */
export type StreamedChat = { origin: string; store: string; chat: ChatThread; deleted: boolean };

/**
 * `chat` as pushed: the reply streaming in (`live`) in its message, the newest
 * messages only, each text cut, the whole under CHAT_STREAM_MAX_BYTES. Every
 * message reads as saved: only the page that ran the chat saves it to memory.
 */
export function streamableChat(chat: ChatThread, live: { id: string; text: string } | null): ChatThread {
  const cut = (text: string) => (text.length > CHAT_STREAM_TEXT_CHARS ? `${text.slice(0, CHAT_STREAM_TEXT_CHARS)}\n…` : text);
  let messages: ChatMessage[] = chat.messages.slice(-CHAT_STREAM_MESSAGES).map((m) => ({
    ...m,
    text: cut(m.id === live?.id ? live.text : m.text),
    saved: true,
  }));
  const size = (list: ChatMessage[]) => JSON.stringify({ ...chat, messages: list }).length;
  while (messages.length > 1 && size(messages) > CHAT_STREAM_MAX_BYTES) messages = messages.slice(1);
  return { ...chat, messages };
}

/** The pushed chat in an announcement, or null when it is not one. */
export function readStreamedChat(payload: unknown): StreamedChat | null {
  const value = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  const chat = value?.chat && typeof value.chat === "object" ? (value.chat as Record<string, unknown>) : null;
  if (!value || typeof value.origin !== "string" || !chat || typeof chat.id !== "string" || !Array.isArray(chat.messages)) {
    return null;
  }
  const messages = chat.messages.filter(
    (m): m is ChatMessage =>
      !!m && typeof m === "object" && typeof (m as ChatMessage).id === "string" && typeof (m as ChatMessage).text === "string",
  );
  const { store, deleted, ...thread } = chat;
  return {
    origin: value.origin,
    store: typeof store === "string" ? store : "",
    chat: { ...(thread as ChatThread), messages },
    deleted: deleted === true,
  };
}

/*
 * A change made here outside a reply goes to every other page by the same
 * stream (the owner, 2026-10-28: a chat removed or renamed on the phone stayed
 * as it was on the desktop, and the other way round).
 */

/** `chat` as it now stands (renamed), its newest turns as a reply pushes them. */
export function pushChatChange(store: string, chat: ChatThread): Promise<void> {
  return invoke("chat_stream_push", { chat: { ...streamableChat(chat, null), store }, origin: CHAT_ORIGIN });
}

/** Chat `id` was deleted: the id alone, marked `deleted`. */
export function pushChatDeleted(store: string, id: string): Promise<void> {
  return invoke("chat_stream_push", { chat: { id, messages: [], deleted: true, store }, origin: CHAT_ORIGIN });
}

/**
 * `incoming` merged into this device's copy (`local`, if it has one): a
 * message it holds is replaced, a new one added, in time order. A chat it does
 * not have yet joins `workspaceId`, this device's first workspace.
 */
export function mergeChat(local: ChatThread | undefined, incoming: ChatThread, workspaceId: string): ChatThread {
  if (!local) return { ...incoming, workspaceId };
  const byId = new Map(local.messages.map((m) => [m.id, m] as const));
  for (const m of incoming.messages) byId.set(m.id, { ...byId.get(m.id), ...m });
  const messages = [...byId.values()].sort((a, b) => a.at - b.at);
  return {
    ...local,
    title: incoming.title || local.title,
    updatedAt: Math.max(local.updatedAt, incoming.updatedAt),
    messages,
  };
}

/**
 * The page running a reply: pushes `chat` (with `live`) while `running`, at
 * most every CHAT_STREAM_EVERY_MS, and once more as it stops, so the finished
 * reply reaches every device.
 */
export function usePushChat(store: string, chat: ChatThread | null, live: { id: string; text: string } | null, running: boolean): void {
  const latest = useRef({ chat, live });
  latest.current = { chat, live };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sent = useRef("");
  const wasRunning = useRef(false);
  useEffect(() => {
    const push = () => {
      timer.current = null;
      const now = latest.current;
      if (!now.chat) return;
      const pushed = { ...streamableChat(now.chat, now.live), store };
      const key = JSON.stringify(pushed);
      if (key === sent.current) return;
      sent.current = key;
      void invoke("chat_stream_push", { chat: pushed, origin: CHAT_ORIGIN }).catch(() => {
        sent.current = "";
      });
    };
    if (running) {
      wasRunning.current = true;
      if (!timer.current) timer.current = setTimeout(push, CHAT_STREAM_EVERY_MS);
    } else if (wasRunning.current) {
      // The reply ended: its final text goes now, not after the pause.
      wasRunning.current = false;
      if (timer.current) clearTimeout(timer.current);
      push();
    }
  }, [store, chat, live, running]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
}

/** Every other page: hands each chat pushed for `store` by another page to `apply`. */
export function useReceiveChats(store: string, apply: (chat: ChatThread, deleted: boolean) => void): void {
  const applyRef = useRef(apply);
  applyRef.current = apply;
  useEffect(() => {
    let stopped = false;
    let unlisten: (() => void) | null = null;
    void listen(CHAT_STREAM, (event) => {
      const pushed = readStreamedChat(event.payload);
      if (pushed && pushed.origin !== CHAT_ORIGIN && pushed.store === store) applyRef.current(pushed.chat, pushed.deleted);
    }).then(
      (stop) => {
        if (stopped) stop();
        else unlisten = stop;
      },
      () => undefined,
    );
    return () => {
      stopped = true;
      unlisten?.();
    };
  }, [store]);
}
