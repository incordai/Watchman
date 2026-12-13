// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { CHAT_ID_PREFIX } from "./chatMemory";
import type { ChatFile } from "./chatFiles";
import type { ChatUsage } from "./chatUsage";
import type { ChatVisualPayload } from "./chatCardsData";
import type { ExplainMeta } from "../../explain/model/explainTool";
import { activeCli, activeModel } from "../../providers/model/activeCli";

/*
 * The Chat window's local index: workspaces, the chats in each, and their
 * messages, kept on this machine for an instant sidebar. Memory holds the
 * durable copy of every turn (see chatMemory.ts); a chat missing here can be
 * reopened from memory.
 *
 * Ids are the keys, never names: a workspace or chat can be renamed freely.
 */

/** The Chat window's own index; each agent and company part keeps one of its own under another key. */
export const CHAT_STORE_KEY = "watchman.chat.v1";
/** The most chats kept locally; older ones remain in memory and reopen from there. */
export const MAX_LOCAL_CHATS = 300;

export type ChatRole = "user" | "assistant";

export type ChatMessage = {
  id: string;
  role: ChatRole;
  text: string;
  /** Epoch ms. */
  at: number;
  /** In the engine's chat memory. */
  saved?: boolean;
  /** On a user message: what the reply to it used, step by step (chatUsage.ts). */
  usage?: ChatUsage;
  /** On a user message: the files added to it, text files with their text (chatFiles.ts). */
  files?: ChatFile[];
  /**
   * On a reply: the spoken dot-art explanations its agent gave with the engine's `explain` tool, each by its call
   * id (the card's seed), shown before the reply's text (`features/explain`, `ui/ChatPage.tsx`).
   */
  explains?: ChatExplain[];
  /** Structured interactive visual boxes (market radar charts, local weather, news) attached to an assistant reply. */
  visualCards?: ChatVisualPayload;
};

/** One explanation in a reply: its tool call's id and what it says. */
export type ChatExplain = ExplainMeta & { id: string };

/** A reply's explanations with `next` in place of the one of its call (it streams in), else added at the end. */
export function withExplain(explains: readonly ChatExplain[], next: ChatExplain): ChatExplain[] {
  return explains.some((e) => e.id === next.id) ? explains.map((e) => (e.id === next.id ? next : e)) : [...explains, next];
}

export type ChatThread = {
  /** Also the conversation id in memory. */
  id: string;
  workspaceId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
  /** Local calendar date (`YYYY-MM-DD`) when auto-created as a daily personal assistant chat. */
  dailyDate?: string;
};

/**
 * A Chat window group ("Personal", "Office", …). The first is Personal, whose
 * memory is the owner's own chat; each other one keeps its chats in a memory
 * of its own, `memoryId` once the engine has registered it (`chatGroups.ts`).
 */
export type Workspace = { id: string; name: string; createdAt: number; memoryId?: string };

/**
 * The model providers a chat can answer with, each run one-shot (`-p`-style),
 * apart from any coding session. Claude first: it is the default. Coding
 * harnesses built on these (Incord Code) belong to projects, not to chat.
 * `local` is Incord Mini on this PC, which answers chat and nothing else
 * (`sessions/model/session.ts` CHAT_ONLY_HARNESSES).
 *
 * Copilot is here as it is in a session (the owner, 2026-11-20: "the GitHub Copilot model is missing from the chat's
 * model choices"; `copilotText.ts` has answered Chat replies since 2026-11-20). Which of these the picker shows, and
 * which binary each runs, is the sessions' own: `isHarnessAvailable` (`harness/core/availability.ts`) and the
 * `resolve*Binary` calls of `harness/core/child.ts`; Chat keeps no copy of either (the owner, 2026-11-20: "use the
 * same path we have in sessions").
 *
 * `api` is the API services whose key is saved (Z.ai, the Anthropic API, OpenRouter, Manthan), asked directly by the
 * engine without Incode (the owner, 2026-11-27: "Incode is code, not chat; the API models can chat too";
 * `harness/providers/api/apiText.ts`).
 */
export const CHAT_HARNESSES = ["claude", "codex", "antigravity", "copilot", "local", "api"] as const;
export type ChatHarness = (typeof CHAT_HARNESSES)[number];

export const isChatHarness = (value: unknown): value is ChatHarness =>
  typeof value === "string" && (CHAT_HARNESSES as readonly string[]).includes(value);

export type ChatState = {
  workspaces: Workspace[];
  chats: ChatThread[];
  activeWorkspaceId: string;
  /** Which CLI answers; `model` is one of its models. */
  harness: ChatHarness;
  model: string;
  modelSettings: Record<string, string>;
};

const uid = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/** A new conversation id; `prefix` marks whose chats it belongs to (the Chat window's by default). */
export const newChatId = (prefix = CHAT_ID_PREFIX) => `${prefix}${uid()}`;
export const newWorkspaceId = () => `ws-${uid()}`;

/** Starting chat harness/model from the user's active CLI/model so new chat windows don't fall back to logged-out Claude. */
export function initialChatChoice(): { harness: ChatHarness; model: string } {
  const cli = activeCli();
  const picked = activeModel() ?? "";
  if (cli === "incode" && picked) {
    const bare = picked.replace(/^(incode|api):/, "");
    const sep = bare.indexOf("::");
    if (sep > 0) {
      const route = bare.slice(0, sep).trim().toLowerCase();
      const rest = bare.slice(sep + 2).trim();
      const cliMap: Record<string, ChatHarness> = { "claude-code": "claude", codex: "codex", antigravity: "antigravity" };
      if (route in cliMap) return { harness: cliMap[route]!, model: rest };
      return { harness: "api", model: `api:${bare}` };
    }
  }
  if (cli && isChatHarness(cli)) return { harness: cli, model: picked };
  return { harness: "claude", model: "" };
}

/** The workspace every install starts with. */
export function initialState(now = Date.now()): ChatState {
  const id = newWorkspaceId();
  const start = initialChatChoice();
  return {
    workspaces: [{ id, name: "Personal", createdAt: now }],
    chats: [],
    activeWorkspaceId: id,
    harness: start.harness,
    model: start.model,
    modelSettings: {},
  };
}

/** Repairs anything malformed rather than failing: a bad row is dropped, never the whole history. */
export function normalizeState(raw: unknown, now = Date.now()): ChatState {
  const base = initialState(now);
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Partial<ChatState>;
  const workspaces = Array.isArray(r.workspaces)
    ? r.workspaces.filter((w): w is Workspace => !!w && typeof w.id === "string" && typeof w.name === "string")
    : [];
  if (!workspaces.length) workspaces.push(base.workspaces[0]!);
  const known = new Set(workspaces.map((w) => w.id));
  const fallback = workspaces[0]!.id;
  const chats = Array.isArray(r.chats)
    ? r.chats
        .filter((c): c is ChatThread => !!c && typeof c.id === "string" && Array.isArray(c.messages))
        .map((c) => ({ ...c, workspaceId: known.has(c.workspaceId) ? c.workspaceId : fallback }))
    : [];
  return {
    workspaces,
    chats,
    activeWorkspaceId: known.has(r.activeWorkspaceId ?? "") ? r.activeWorkspaceId! : fallback,
    // Stored before a chat could pick its CLI: that was always Claude.
    harness: isChatHarness(r.harness) ? r.harness : "claude",
    model: typeof r.model === "string" ? r.model : "",
    modelSettings: r.modelSettings && typeof r.modelSettings === "object" ? r.modelSettings : {},
  };
}

/* ── Pure updates ─────────────────────────────────────────────────────────── */

export function addWorkspace(state: ChatState, name: string, now = Date.now()): ChatState {
  const workspace = { id: newWorkspaceId(), name: name.trim() || "Workspace", createdAt: now };
  return { ...state, workspaces: [...state.workspaces, workspace], activeWorkspaceId: workspace.id };
}

export function renameWorkspace(state: ChatState, id: string, name: string): ChatState {
  const next = name.trim();
  if (!next) return state;
  return { ...state, workspaces: state.workspaces.map((w) => (w.id === id ? { ...w, name: next } : w)) };
}

/**
 * Removes a workspace; its chats move to the first one, Personal, so no
 * history is lost. Personal itself stays: it is the owner's own chat memory.
 * Their memory moves with them (`chatGroups.ts` moveGroupChatsToPersonal).
 */
export function removeWorkspace(state: ChatState, id: string): ChatState {
  if (id === state.workspaces[0]?.id) return state;
  const remaining = state.workspaces.filter((w) => w.id !== id);
  if (!remaining.length) return state;
  const home = remaining[0]!.id;
  return {
    ...state,
    workspaces: remaining,
    chats: state.chats.map((c) => (c.workspaceId === id ? { ...c, workspaceId: home } : c)),
    activeWorkspaceId: state.activeWorkspaceId === id ? home : state.activeWorkspaceId,
  };
}

/** A chat's title from its first message: the first line, trimmed to a sidebar's width. */
export function titleFrom(text: string): string {
  const line = text.trim().split(/\r?\n/)[0] ?? "";
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line || "New chat";
}

export function startChat(
  state: ChatState,
  firstMessage: string,
  now = Date.now(),
  idPrefix = CHAT_ID_PREFIX,
  dailyDate?: string,
): [ChatState, ChatThread] {
  const chat: ChatThread = {
    id: newChatId(idPrefix),
    workspaceId: state.activeWorkspaceId,
    title: titleFrom(firstMessage),
    createdAt: now,
    updatedAt: now,
    messages: [],
    ...(dailyDate ? { dailyDate } : {}),
  };
  const chats = [chat, ...state.chats].slice(0, MAX_LOCAL_CHATS);
  return [{ ...state, chats }, chat];
}

export function updateChat(state: ChatState, id: string, change: (chat: ChatThread) => ChatThread): ChatState {
  return { ...state, chats: state.chats.map((c) => (c.id === id ? change(c) : c)) };
}

export function upsertChat(state: ChatState, chat: ChatThread): ChatState {
  const exists = state.chats.some((c) => c.id === chat.id);
  return {
    ...state,
    chats: exists ? state.chats.map((c) => (c.id === chat.id ? chat : c)) : [chat, ...state.chats].slice(0, MAX_LOCAL_CHATS),
  };
}

export function removeChat(state: ChatState, id: string): ChatState {
  return { ...state, chats: state.chats.filter((c) => c.id !== id) };
}

/* ── Persistence ──────────────────────────────────────────────────────────── */

/** One index on this machine, under its own storage key. */
export interface ChatStore {
  readonly key: string;
  load(): ChatState;
  /**
   * Stores the index. Returns the reason when the browser refuses (full or
   * blocked) — the chat is still in memory, but the caller should say so.
   */
  save(state: ChatState): string | null;
  subscribe(listener: () => void): () => void;
  /** Tests only: forget the in-memory copy. */
  reset(): void;
}

function createChatStore(key: string): ChatStore {
  const changeEvent = `watchman:chat-store:${key}`;
  let cache: ChatState | null = null;
  const store: ChatStore = {
    key,
    load() {
      if (cache) return cache;
      let raw: unknown = null;
      try {
        const text = localStorage.getItem(key);
        raw = text ? JSON.parse(text) : null;
      } catch {
        raw = null;
      }
      cache = normalizeState(raw);
      if (!raw) store.save(cache);
      return cache;
    },
    save(state) {
      cache = state;
      let failure: string | null = null;
      try {
        localStorage.setItem(key, JSON.stringify(state));
      } catch (reason) {
        failure = reason instanceof Error ? reason.message : String(reason);
      }
      if (typeof window !== "undefined") window.dispatchEvent(new Event(changeEvent));
      return failure;
    },
    subscribe(listener) {
      window.addEventListener(changeEvent, listener);
      return () => window.removeEventListener(changeEvent, listener);
    },
    reset() {
      cache = null;
    },
  };
  return store;
}

const stores = new Map<string, ChatStore>();

/** The index kept under `key`, one instance per key so every reader shares its cache. */
export function chatStore(key: string = CHAT_STORE_KEY): ChatStore {
  let store = stores.get(key);
  if (!store) {
    store = createChatStore(key);
    stores.set(key, store);
  }
  return store;
}

/** Drops the index kept under `key`, for an agent or company part that was removed. */
export function forgetChatStore(key: string): void {
  stores.get(key)?.reset();
  stores.delete(key);
  try {
    localStorage.removeItem(key);
  } catch {
    // Storage unavailable: nothing was kept to remove.
  }
}

/* The Chat window's own index, as it has always been read. */
export const loadChatState = () => chatStore().load();
export const saveChatState = (state: ChatState) => chatStore().save(state);
export const subscribeChatState = (listener: () => void) => chatStore().subscribe(listener);
/** Tests only: forget the in-memory copy. */
export const resetChatStateCache = () => chatStore().reset();
