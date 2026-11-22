// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { reportError } from "../../notifications/model/errorNotices";
import { registerSpace, renameSpace } from "../../spaces/model/spaceRegistry";
import { deleteMemoryChat, fetchMemoryChat, saveTurns, USER_CHAT, type MemoryScope } from "./chatMemory";
import type { ChatScope } from "./chatScope";
import { chatStore, type ChatState, type ChatStore, type ChatThread } from "./chatStore";

/*
 * The Chat window's groups, each with a memory of its own (the owner,
 * 2026-11-02: "the chat is only one memory, personal; let the user create
 * more chat groups, like personal, office"). The first group is Personal,
 * the owner's own chat (`USER_CHAT`, engine `user_chat`); every other group
 * (Office, Family, …) is a space of kind `chat` the engine registers
 * (`spaces/model/spaceRegistry.ts` registerSpace, engine
 * `layout/registry_spaces.rs` KIND_CHAT) the first time it is used, kept as
 * the group's `memoryId`. A group's chats are saved to, and recalled from,
 * its own memory only.
 *
 * Read by `ui/ChatPage.tsx` (withGroupMemory, and the effects that register a
 * group, rename it and move a removed group's chats). Sibling: an agent or a
 * company gets its memory the same way (`spaces/model/spaces.ts` spaceScope).
 */

/** The memory of group `id` in `state`: Personal's own chat, a group's space, or null while it has no id yet. */
export function groupMemory(state: ChatState, id: string): MemoryScope | null {
  if (id === state.workspaces[0]?.id) return USER_CHAT;
  const group = state.workspaces.find((w) => w.id === id);
  return group?.memoryId ? { space: group.memoryId } : null;
}

/**
 * `scope` saving to and recalling from the open group's memory: the Chat
 * window only; an agent's or a company's page keeps its own. While a new
 * group waits for its id nothing is saved (its turns stay marked unsaved and
 * go in once it has one), and nothing from another group is recalled.
 */
export function withGroupMemory(scope: ChatScope, state: ChatState): ChatScope {
  if (!scope.chatWindow) return scope;
  const save = groupMemory(state, state.activeWorkspaceId);
  return { ...scope, save, recall: save ? [save] : [] };
}

/** The group that needs registering before its chats can be saved: the open one, not Personal, without an id. */
export function groupToRegister(state: ChatState): { id: string; name: string } | null {
  const id = state.activeWorkspaceId;
  if (id === state.workspaces[0]?.id) return null;
  const group = state.workspaces.find((w) => w.id === id);
  return group && !group.memoryId ? { id: group.id, name: group.name } : null;
}

/** `state` with group `id` given `memoryId`, if it is still there and still has none; the same object otherwise. */
export function withGroupMemoryId(state: ChatState, id: string, memoryId: string): ChatState {
  if (!state.workspaces.some((w) => w.id === id && !w.memoryId)) return state;
  return { ...state, workspaces: state.workspaces.map((w) => (w.id === id ? { ...w, memoryId } : w)) };
}

/** A chat any of whose turns reached memory: one whose memory has to move with it. */
const inMemory = (chat: ChatThread) => chat.messages.some((m) => m.saved);

/** Moves one chat's memory from `from` to `to`: saved there first, then forgotten here, so it is never lost. */
export async function moveChatMemory(convId: string, from: MemoryScope, to: MemoryScope): Promise<void> {
  const turns = await fetchMemoryChat(convId, from);
  if (turns.length) await saveTurns(convId, turns, to);
  await deleteMemoryChat(convId, from);
}

type Engine = {
  register: (name: string) => Promise<string>;
  move: (convId: string, from: MemoryScope, to: MemoryScope) => Promise<void>;
};

const engine: Engine = { register: (name) => registerSpace(name, "chat"), move: moveChatMemory };

/**
 * Registers `group` and moves the memory of its chats saved before it had
 * one (they went to Personal) into it. Returns the id; a chat whose memory
 * could not move is named in `failed`, and stays in Personal's memory.
 */
export function registerGroup(
  state: ChatState,
  group: { id: string; name: string },
  via: Engine = engine,
): Promise<{ memoryId: string; failed: string[] }> {
  // The Chat window and a note kept in the group (`chatGroupMemory`) may both
  // ask at once: one registration, both waiting on it.
  const running = registrations.get(group.id);
  if (running) return running;
  const registration = registerOnce(state, group, via).finally(() => registrations.delete(group.id));
  registrations.set(group.id, registration);
  return registration;
}

/** Registrations still running, by group id (`registerGroup`). */
const registrations = new Map<string, Promise<{ memoryId: string; failed: string[] }>>();

async function registerOnce(
  state: ChatState,
  group: { id: string; name: string },
  via: Engine,
): Promise<{ memoryId: string; failed: string[] }> {
  const memoryId = await via.register(group.name);
  const failed: string[] = [];
  for (const chat of state.chats.filter((c) => c.workspaceId === group.id && inMemory(c))) {
    await via.move(chat.id, USER_CHAT, { space: memoryId }).catch(() => failed.push(chat.title || chat.id));
  }
  return { memoryId, failed };
}

/**
 * The memory of the Chat window's group `id`, as `groupMemory` reads it from
 * the Chat window's own index (`chatStore()`); a group without one yet is
 * registered first (`registerGroup`) and its id kept in that index, as the
 * Chat window does when the group is opened. A group no longer there is
 * Personal. Called by `notes/noteMemory.ts` for a note kept in a group.
 */
export async function chatGroupMemory(id: string, store: ChatStore = chatStore()): Promise<MemoryScope> {
  const state = store.load();
  const known = groupMemory(state, id);
  if (known) return known;
  const group = state.workspaces.find((w) => w.id === id);
  if (!group) return USER_CHAT;
  const { memoryId, failed } = await registerGroup(state, { id: group.id, name: group.name });
  store.save(withGroupMemoryId(store.load(), group.id, memoryId));
  if (failed.length) {
    // Said as the Chat window says it when it registers the group (`ChatPage.tsx`).
    reportError(
      `chat:group-memory:${group.id}`,
      "Some chats stayed in Personal's memory",
      {
        say: `Some chats could not move into "${group.name}"'s memory. They are still kept in Personal's memory, so nothing is lost.`,
        details: failed.join(", "),
      },
    );
  }
  return { space: memoryId };
}

/** Moves the memory of a removed group's chats into Personal, where the chats themselves go (`removeWorkspace`). */
export async function moveGroupChatsToPersonal(
  state: ChatState,
  id: string,
  via: Pick<Engine, "move"> = engine,
): Promise<string[]> {
  const from = groupMemory(state, id);
  if (!from || from === USER_CHAT) return [];
  const failed: string[] = [];
  for (const chat of state.chats.filter((c) => c.workspaceId === id && inMemory(c))) {
    await via.move(chat.id, from, USER_CHAT).catch(() => failed.push(chat.title || chat.id));
  }
  return failed;
}

/** Renames a group's memory with the group, when it has one. */
export async function renameGroupMemory(state: ChatState, id: string, name: string, rename = renameSpace): Promise<void> {
  const group = state.workspaces.find((w) => w.id === id);
  if (group?.memoryId && id !== state.workspaces[0]?.id) await rename(group.memoryId, name.trim());
}
