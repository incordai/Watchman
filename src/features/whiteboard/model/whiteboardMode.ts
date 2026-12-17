// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";

/*
 * WHITEBOARD MODE (the owner, 2026-11-17, for students: "whatever we ask is shown only on the whiteboard; the
 * character with voice in hands-free is also visible on the whiteboard"). A per-chat switch in the composer's +
 * menu, beside Research (sessions/ui/Composer.tsx for a project chat, chat/ui/ChatPage.tsx for the Chat page).
 * While it is on, every turn of that chat carries `whiteboardModeInstructions`: answer on Watchman Whiteboard with
 * its tools, and keep the chat reply to a short spoken summary, which hands-free reads aloud. The block is the same
 * text for Claude, Codex and agy (app/hooks/useSubmitSession.ts for project chats, chat/model/chatPrompt.ts for the
 * Chat page). While hands-free speaks for such a chat, its character shows on the board (boardVoice.ts).
 *
 * Kept in this window's storage, by chat: `session:<id>` and `chat:<id>`, so it needs no change to how sessions are
 * saved. Only the newest MAX_CHATS chats with it on are kept.
 */

export const WHITEBOARD_MODE_KEY = "watchman.whiteboardMode";
/** Where the block came from, in the session's prompt parts (sessions/model/promptOrigin.ts): never the owner. */
export const WHITEBOARD_MODE_ORIGIN = "automated:whiteboard_mode" as const;
const MAX_CHATS = 200;

export type ChatKey = `session:${string}` | `chat:${string}`;
export const sessionChat = (id: string): ChatKey => `session:${id}`;
export const pageChat = (id: string): ChatKey => `chat:${id}`;

/** The part of `Storage` the store uses, so tests give their own. */
export type KeyValueStorage = Pick<Storage, "getItem" | "setItem">;

export type WhiteboardModeStore = {
  isOn: (key: ChatKey) => boolean;
  set: (key: ChatKey, on: boolean) => void;
  subscribe: (listener: () => void) => () => void;
  /** A stable snapshot for `useSyncExternalStore`: changes whenever any chat's switch does. */
  version: () => number;
};

function readKeys(storage: KeyValueStorage | null): string[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(WHITEBOARD_MODE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === "string") : [];
  } catch {
    return [];
  }
}

export function createWhiteboardModeStore(storage: KeyValueStorage | null): WhiteboardModeStore {
  let keys = readKeys(storage);
  let version = 0;
  const listeners = new Set<() => void>();
  return {
    isOn: (key) => keys.includes(key),
    set(key, on) {
      if (keys.includes(key) === on) return;
      keys = on ? [...keys, key].slice(-MAX_CHATS) : keys.filter((known) => known !== key);
      version += 1;
      try {
        storage?.setItem(WHITEBOARD_MODE_KEY, JSON.stringify(keys));
      } catch {
        // Storage unavailable: the switch lasts for this run only.
      }
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    version: () => version,
  };
}

function windowStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The app's store. */
export const whiteboardMode = createWhiteboardModeStore(windowStorage());

/** Whether `key`'s chat is in Whiteboard mode, kept up to date (null: no chat yet, off). */
export function useWhiteboardMode(key: ChatKey | null): boolean {
  useSyncExternalStore(whiteboardMode.subscribe, whiteboardMode.version);
  return key !== null && whiteboardMode.isOn(key);
}

/*
 * The Chat page's chat now shown, so the voice can tell which chat it speaks for (voice mode on the Chat page has no
 * session: voice/model/notificationSpeech.ts). Set by chat/ui/ChatPage.tsx.
 */
let shownPageChat: ChatKey | null = null;
let newChatWhiteboardActive = false;
export function setShownPageChat(key: ChatKey | null): void {
  shownPageChat = key;
}
export function setNewChatWhiteboardActive(on: boolean): void {
  newChatWhiteboardActive = on;
}
export const isNewChatWhiteboardActive = (): boolean => newChatWhiteboardActive;

/** The chat voice mode speaks for: the session it was opened from, else the Chat page's chat shown. */
export function voiceChat(voiceSession: string | null): ChatKey | null {
  return voiceSession ? sessionChat(voiceSession) : shownPageChat;
}

/**
 * What a project chat's turn appends (app/hooks/useSubmitSession.ts): the block, after a blank line, while session
 * `sessionId` is in Whiteboard mode; nothing for a raw command (a slash command the agent's CLI runs itself).
 */
export function whiteboardTurnBlock(store: Pick<WhiteboardModeStore, "isOn">, sessionId: string, rawCommand: boolean): string {
  return !rawCommand && store.isOn(sessionChat(sessionId)) ? `\n\n${whiteboardModeInstructions()}` : "";
}

/** What every agent is told on each turn of a chat in Whiteboard mode. The same text for every agent. */
export function whiteboardModeInstructions(): string {
  return [
    "<watchman_whiteboard_mode>",
    "Whiteboard mode is on for this chat: the student sees your answer only on Watchman Whiteboard, and hears your chat reply.",
    "- Answer on the board with your whiteboard tools (via Watchman's Whiteboard HTTP API / whiteboard.<tool>). Call open_board first.",
    "- Check mathematics with check_math before you write it, then write the working with draw_math (one step per line, LaTeX; \\ce for chemistry, \\pu for quantities).",
    "- Use draw_plot for functions, draw_chart for data with its explanation, draw_geometry for constructions, draw_molecule for structures, draw_chart3d for 3D, draw_table and draw_mermaid for tables and diagrams, and write_answer for a few words.",
    "- For other subjects: draw_timeline (history), draw_cycle (processes), draw_parts (labelled parts), draw_circuit, draw_map, draw_music; board_index lists the tool for every subject.",
    "- When asked to answer as a structured interactive Page/Doc, emit clean Markdown with conclusion-first summary, ## panels, fenced ```diagram JSON (architecture|workflow|sequence|dataflow|lifecycle|erd|class|tree|timeline|waterfall), and/or fenced ```widget HTML.",
    "- When revising an existing Page, document, or widget, edit ONLY the requested section/panel (wrapped in <section_patch>...</section_patch>) or emit a unified diff — NEVER regenerate untouched sections.",
    "- When the student says a part is wrong, fix it on the board: edit_items or delete_items on its id, or the same tool again with replace=PREFIX.",
    "- Give each drawing a say narration, one short sentence per part, so the student hears it as it is drawn.",
    "- Your chat reply is only a short spoken summary: one to three plain sentences, with no formulas, symbols, code, links or markdown. It is read aloud, and the board holds everything else.",
    "- If a board tool fails, say so in one sentence in your reply.",
    "</watchman_whiteboard_mode>",
  ].join("\n");
}
