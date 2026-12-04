// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { fetchEngine, list, record } from "../../memory/model/memoryEngine";

/*
 * The Chat window's memory, in the Incord engine.
 *
 * The Chat window saves to the local user's own chat (engine `user_chat`),
 * which is kept apart from every project: no project read ever reaches it
 * (`api/user_chat_api.rs`). A turn goes there with `user_chat: true` and
 * nothing that names a project — the engine refuses `user_chat` together
 * with `cwd`, `space` or `assign_name` (`api/ingest.rs` `ingest_batch`). The
 * engine resolves the local user when no `user_id` is sent.
 *
 * An agent, a company or a department is a project of its own, named by the
 * id the engine minted for it, and saves and searches with `space`.
 */

/** Every chat conversation id starts with this, so the chat history can be told apart in memory. */
export const CHAT_ID_PREFIX = "wchat-";

/**
 * One separate part of memory, which a scoped search reads alone: the local
 * user's own chat, or a project (an agent, company or department) by the id
 * the engine minted for it (spaces `spaceScope`).
 */
export type MemoryScope = { userChat: true } | { space: string };

/** The local user's own chat with the AI — never a project. */
export const USER_CHAT: MemoryScope = { userChat: true };

const isUserChat = (scope: MemoryScope): scope is { userChat: true } => "userChat" in scope;

export class ChatMemoryError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ChatMemoryError";
  }
}

async function chatCall(
  path: string,
  init?: { method?: string; json?: unknown; signal?: AbortSignal },
): Promise<Record<string, unknown>> {
  const { json, method, signal } = init ?? {};
  const response = await fetchEngine(path, {
    method: method ?? (json === undefined ? "GET" : "POST"),
    signal,
    ...(json === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(json) }),
  });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const said = record(body).error;
    throw new ChatMemoryError(
      typeof said === "string" && said ? said : `memory engine answered ${response.status}`,
      response.status,
    );
  }
  return record(body);
}

export type SavedTurn = { id: string; role: "user" | "assistant"; text: string; at: number };

/**
 * The engine request that saves turns of one chat. Pure, so the "never a
 * project" rule is tested on the exact body that is sent.
 */
export function saveRequest(convId: string, turns: SavedTurn[], scope: MemoryScope = USER_CHAT) {
  return {
    conv_id: convId,
    ...(isUserChat(scope) ? { user_chat: true } : { space: scope.space }),
    messages: turns
      .filter((t) => t.text.trim())
      .map((t) => ({
        role: t.role,
        content: t.text,
        // Stable per turn: saving the same turn again stores nothing twice.
        client_msg_id: `${convId}:${t.id}`,
        timestamp: Math.floor(t.at / 1000),
      })),
  };
}

/** `POST /v1/memory/messages/batch` — the turns, into the local user's memory under `scope`. */
export async function saveTurns(convId: string, turns: SavedTurn[], scope: MemoryScope = USER_CHAT): Promise<void> {
  const body = saveRequest(convId, turns, scope);
  if (!body.messages.length) return;
  await chatCall(ENGINE_API.memory.messagesBatch, { json: body });
}

export type MemoryHit = {
  convId: string;
  role: string;
  content: string;
  score: number;
  /** The memory topics the engine filed the hit under, when it says (`topic_ids` on a search hit). */
  topicIds?: string[];
  /** The project it was found in, by id; none for the user's own chat. */
  space?: string;
};

const RECALL_HITS = 6;

const score = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

const topicIdsOf = (value: unknown): string[] =>
  list(value).filter((id): id is string => typeof id === "string" && /^t-[0-9a-f]{24}$/.test(id));

/**
 * What was said in one part of memory that bears on this message: the user's
 * chat through its own search, a project through `/v1/memory/search` scoped
 * by `space`.
 */
export async function recallChatMemory(
  query: string,
  signal?: AbortSignal,
  scope: MemoryScope = USER_CHAT,
  live = false,
): Promise<MemoryHit[]> {
  if (isUserChat(scope)) {
    const body = await chatCall(ENGINE_API.userChat.search(query, RECALL_HITS, live), { signal });
    return list(body.hits)
      .map((raw) => {
        const h = record(raw);
        return {
          convId: typeof h.conv_id === "string" ? h.conv_id : "",
          role: "",
          content: typeof h.text === "string" ? h.text : "",
          score: score(h.score),
          topicIds: topicIdsOf(h.topic_ids),
        };
      })
      .filter((m) => m.content);
  }
  const body = await chatCall(ENGINE_API.memory.search, {
    json: { query, top_k: RECALL_HITS, space: scope.space, include_recent: false },
    signal,
  });
  return list(body.matches)
    .map((raw) => {
      const m = record(raw);
      return {
        convId: typeof m.conv_id === "string" ? m.conv_id : "",
        role: typeof m.role === "string" ? m.role : "",
        content: typeof m.content === "string" ? m.content : "",
        score: score(m.score),
        topicIds: topicIdsOf(m.topic_ids),
        space: scope.space,
      };
    })
    .filter((m) => m.content);
}

/**
 * Recall across several parts of memory at once — a company-level chat reads
 * the company and every department. The engine's search takes one space per
 * call (`search_api.rs` `memory_bundle`), so each is asked on its own and the
 * hits are merged by score. A part that fails is left out rather than failing
 * the whole recall; only if every part fails is the first failure raised.
 */
export async function recallAcross(
  query: string,
  scopes: readonly MemoryScope[],
  signal?: AbortSignal,
  topK = 6,
  live = false,
): Promise<MemoryHit[]> {
  const results = await Promise.allSettled(scopes.map((scope) => recallChatMemory(query, signal, scope, live)));
  const hits = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  if (!hits.length) {
    const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (failed) throw failed.reason;
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, topK);
}

export type MemoryChat = { id: string; title: string; createdAt: number; updatedAt: number; messageCount: number };

/** The most conversations the engine lists from a user chat in one answer (`user_chat_api.rs`). */
const USER_CHAT_LIST_MAX = 500;
/** The most turns of one user-chat conversation the engine returns per page (`user_chat_api.rs`). */
const USER_CHAT_TURNS_MAX = 1000;

/**
 * The chats memory holds, for history this machine no longer has locally,
 * picked out by their id prefix. The user's chat lists its own conversations
 * (without titles: the page titles them from the first turn); a project's
 * chats come from the engine's list of every project conversation.
 */
export async function listMemoryChats(idPrefix = CHAT_ID_PREFIX, scope: MemoryScope = USER_CHAT): Promise<MemoryChat[]> {
  if (isUserChat(scope)) {
    const body = await chatCall(ENGINE_API.userChat.list(USER_CHAT_LIST_MAX));
    return list(body.conversations)
      .map((raw) => {
        const c = record(raw);
        return {
          id: typeof c.session_id === "string" ? c.session_id : "",
          title: "",
          createdAt: 0,
          updatedAt: typeof c.last_at_ms === "number" ? c.last_at_ms : 0,
          messageCount: typeof c.turns === "number" ? c.turns : 0,
        };
      })
      .filter((c) => c.id.startsWith(idPrefix));
  }
  const body = await chatCall(ENGINE_API.conversations.list);
  return list(body.conversations)
    .map((raw) => {
      const c = record(raw);
      const id = typeof c.conv_id === "string" ? c.conv_id : "";
      const seconds = (value: unknown) => (typeof value === "number" ? value * 1000 : 0);
      return {
        id,
        title: typeof c.title === "string" ? c.title : "",
        createdAt: seconds(c.created_at),
        updatedAt: seconds(c.updated_at),
        messageCount: typeof c.message_count === "number" ? c.message_count : 0,
      };
    })
    .filter((c) => c.id.startsWith(idPrefix));
}

const savedRole = (role: unknown): "user" | "assistant" => (role === "assistant" ? "assistant" : "user");

/** One chat's turns, in order: from the user's chat page by page, or a project conversation in one answer. */
export async function fetchMemoryChat(convId: string, scope: MemoryScope = USER_CHAT): Promise<SavedTurn[]> {
  if (isUserChat(scope)) {
    const turns: SavedTurn[] = [];
    let after: number | undefined;
    for (;;) {
      const body = await chatCall(ENGINE_API.userChat.conversation(convId, USER_CHAT_TURNS_MAX, after));
      const page = list(body.turns).map(record);
      for (const t of page) {
        const text = typeof t.text === "string" ? t.text : "";
        if (!text) continue;
        turns.push({
          id: `m${typeof t.idx === "number" ? t.idx : turns.length}`,
          role: savedRole(t.role),
          text,
          at: typeof t.at_ms === "number" ? t.at_ms : 0,
        });
      }
      const last = page[page.length - 1]?.idx;
      // A short page is the last one; an index that doesn't move on would loop.
      if (page.length < USER_CHAT_TURNS_MAX || typeof last !== "number" || (after !== undefined && last <= after)) {
        return turns;
      }
      after = last;
    }
  }
  const body = await chatCall(ENGINE_API.conversations.messages(convId, 2000));
  return list(body.messages)
    .map((raw, i) => {
      const m = record(raw);
      return {
        id: `m${typeof m.idx === "number" ? m.idx : i}`,
        role: savedRole(m.role),
        text: typeof m.content === "string" ? m.content : "",
        at: typeof m.timestamp === "number" ? m.timestamp * 1000 : 0,
      };
    })
    .filter((m) => m.text);
}

/** Forget a chat from memory: from the user's chat, or a project's conversation. */
export async function deleteMemoryChat(convId: string, scope: MemoryScope = USER_CHAT): Promise<void> {
  const path = isUserChat(scope)
    ? ENGINE_API.userChat.conversation(convId)
    : ENGINE_API.conversations.remove(convId);
  await chatCall(path, { method: "DELETE" });
}
