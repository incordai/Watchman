import { ENGINE_API } from "../../../config/engineApi";
import { MEMORY_ENGINE_ORIGIN, list, record } from "../../memory/model/memoryEngine";

/*
 * The Chat window's memory, in the Incord engine.
 *
 * Every chat saves under ONE key: this install's local user, in the `chat`
 * kind of memory — never a project. The engine resolves the local user when
 * no `user_id` is sent (`api/ctx.rs` `resolve_user_local`), and `space` +
 * `space_kind: "chat"` file the turn in the user's chat memory
 * (`api/ingest.rs` `route_space`). Two things are deliberately never sent:
 *
 *   - `cwd`, which would route the turn to a project by folder, and
 *   - a missing `space_kind`, which the engine defaults to `project`.
 */

/** Every chat conversation id starts with this, so the chat history can be told apart in memory. */
export const CHAT_ID_PREFIX = "wchat-";

/**
 * One separate part of memory, which a scoped search reads alone. The Chat
 * window's is the `chat` kind; an agent, a company or a department is a
 * project of its own, named by the id the engine minted for it (spaces
 * `spaceScope`), with no kind.
 */
export type MemoryScope = { space: string; space_kind?: "chat" };

/** The chat memory space: kind `chat`, the engine's own default chat space name. */
export const CHAT_SPACE: MemoryScope = { space: "chat", space_kind: "chat" };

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
  const response = await fetch(`${MEMORY_ENGINE_ORIGIN}${path}`, {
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
export function saveRequest(convId: string, turns: SavedTurn[], scope: MemoryScope = CHAT_SPACE) {
  return {
    conv_id: convId,
    space: scope.space,
    ...(scope.space_kind ? { space_kind: scope.space_kind } : {}),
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
export async function saveTurns(convId: string, turns: SavedTurn[], scope: MemoryScope = CHAT_SPACE): Promise<void> {
  const body = saveRequest(convId, turns, scope);
  if (!body.messages.length) return;
  await chatCall(ENGINE_API.memory.messagesBatch, { json: body });
}

export type MemoryHit = { convId: string; role: string; content: string; score: number };

/**
 * `POST /v1/memory/search` scoped to one part of memory — what was said there
 * that bears on this message. `space_kind` is sent explicitly: omitted, the
 * engine would scope to a project and find nothing.
 */
export async function recallChatMemory(
  query: string,
  signal?: AbortSignal,
  scope: MemoryScope = CHAT_SPACE,
): Promise<MemoryHit[]> {
  const body = await chatCall(ENGINE_API.memory.search, {
    json: {
      query,
      top_k: 6,
      space: scope.space,
      ...(scope.space_kind ? { space_kind: scope.space_kind } : {}),
      include_recent: false,
      include_timeline: false,
      include_neighbors: false,
    },
    signal,
  });
  return list(body.matches)
    .map((raw) => {
      const m = record(raw);
      return {
        convId: typeof m.conv_id === "string" ? m.conv_id : "",
        role: typeof m.role === "string" ? m.role : "",
        content: typeof m.content === "string" ? m.content : "",
        score: typeof m.score === "number" && Number.isFinite(m.score) ? m.score : 0,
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
): Promise<MemoryHit[]> {
  const results = await Promise.allSettled(scopes.map((scope) => recallChatMemory(query, signal, scope)));
  const hits = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  if (!hits.length) {
    const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (failed) throw failed.reason;
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, topK);
}

export type MemoryChat = { id: string; title: string; createdAt: number; updatedAt: number; messageCount: number };

/**
 * The chats memory holds, for history this machine no longer has locally.
 * The engine lists every conversation of the user, so chat ones are picked
 * out by their id prefix.
 */
export async function listMemoryChats(idPrefix = CHAT_ID_PREFIX): Promise<MemoryChat[]> {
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

/** `GET /v1/memory/conversations/{id}/messages` — one chat's turns, in order. */
export async function fetchMemoryChat(convId: string): Promise<SavedTurn[]> {
  const body = await chatCall(ENGINE_API.conversations.messages(convId, 2000));
  return list(body.messages)
    .map((raw, i) => {
      const m = record(raw);
      const role: "user" | "assistant" = m.role === "assistant" ? "assistant" : "user";
      return {
        id: `m${typeof m.idx === "number" ? m.idx : i}`,
        role,
        text: typeof m.content === "string" ? m.content : "",
        at: typeof m.timestamp === "number" ? m.timestamp * 1000 : 0,
      };
    })
    .filter((m) => m.text);
}

/** `DELETE /v1/memory/conversations/{id}` — forget a chat from memory. */
export async function deleteMemoryChat(convId: string): Promise<void> {
  await chatCall(ENGINE_API.conversations.remove(convId), { method: "DELETE" });
}
