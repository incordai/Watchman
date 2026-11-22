// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  ChatMemoryError,
  deleteMemoryChat,
  saveTurns,
  USER_CHAT,
  type MemoryScope,
  type SavedTurn,
} from "../chat/model/chatMemory";
import { chatGroupMemory } from "../chat/model/chatGroups";
import { loadChatState } from "../chat/model/chatStore";
import { clearError, reportError } from "../notifications/model/errorNotices";
import { engineProjectOf, registerEngineProject } from "../projects/model/engineProjects";
import { notePlace, placeKey, type NotePlace } from "./notePlace";
import type { Note } from "./notes";

/*
 * Notes in memory, each kept where it was made (the owner, 2026-11-02,
 * replacing "every note goes to Personal"): a note made in a code session in
 * its project's memory, the way the session keeps its turns there
 * (`sessions/model/sessionMemory.ts` saveSessionTurn, `{ space: project }`);
 * one made from the Chat tab in that chat group's memory (Personal is the
 * owner's own chat, `USER_CHAT`; any other group its own space,
 * `chat/model/chatGroups.ts`). Where a note is kept is `notePlace.ts`.
 *
 * Each note is one conversation (`noteConversation`: `wnote-<id>`, with its
 * space after it in a project or group), not the chat history's `wchat-`, so
 * it never shows as a chat in the Chat window's list
 * (`listMemoryChats` filters by prefix). A note's saved text replaces its
 * last one: the old conversation is forgotten, then the note as it is now is
 * saved, under a turn id made from its `updatedAt`, so a re-sent save stores
 * nothing twice. A note moved to another place is saved there first, then
 * forgotten where it was, as a chat's memory moves (`chatGroups.ts`
 * moveChatMemory), so it is never lost on the way.
 *
 * What memory holds is kept on this machine (`SYNCED_KEY`): per note, the
 * `updatedAt` saved, its place, and the memory it went to, so a later load
 * sees an edit or a move without asking the engine, and a deleted or moved
 * note is forgotten in the right memory.
 *
 * Called by `notes.ts`: `upsertNote` (rememberNote), `deleteNote` (forgetNote)
 * and `loadNotes` (catchUpNotes, which also saves notes made before this
 * existed, moves those saved to Personal before places existed, and retries a
 * save that failed). Sibling: the Chat window saves its own turns the same
 * way (`chat/ui/ChatPage.tsx` through `saveTurns`).
 */

export const NOTE_MEMORY_PREFIX = "wnote-";
/** How long typing must pause before a note goes to memory: not every keystroke. */
export const NOTE_MEMORY_DELAY_MS = 3000;

const SYNCED_KEY = "watchman.notes.inMemory";
const ERROR_KEY = "notes:memory";

/**
 * Note `id`'s conversation in memory `scope`: `wnote-<id>` in the owner's
 * own chat, `wnote-<id>--<space>` in a project or group. A space's
 * conversation is forgotten by its id alone, from the first project holding
 * it (engine `api/conversations.rs` delete_conversation), so a note moving
 * between two spaces must not be one conversation in both.
 */
export function noteConversation(id: string, scope: MemoryScope = USER_CHAT): string {
  return "space" in scope ? `${NOTE_MEMORY_PREFIX}${id}--${scope.space}` : `${NOTE_MEMORY_PREFIX}${id}`;
}

/** What memory keeps of a note: its title, its tags, its text. Empty when there is nothing to keep. */
export function noteMemoryText(note: Pick<Note, "title" | "body" | "tags">): string {
  const body = note.body.trim();
  const title = note.title.trim();
  if (!body && (!title || title === "Untitled")) return "";
  const tags = note.tags.length ? `\nTags: ${note.tags.join(", ")}` : "";
  return `Note: ${title || "Untitled"}${tags}\n\n${body}`.trimEnd();
}

/** The one turn a note is saved as: the owner's own words, at the time it was last changed. */
export function noteMemoryTurn(note: Note): SavedTurn {
  return { id: `v${note.updatedAt}`, role: "user", text: noteMemoryText(note), at: note.updatedAt };
}

/** A note memory holds: the `updatedAt` it holds it at, its place (`placeKey`), and the memory it is in. */
type Synced = { at: number; place: string; scope: MemoryScope };

const PERSONAL = placeKey({ kind: "personal" });

function readScope(raw: unknown): MemoryScope | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (value.userChat === true) return USER_CHAT;
  return typeof value.space === "string" && value.space ? { space: value.space } : null;
}

/**
 * One entry of the kept map. A bare number is an entry from before places:
 * then every note was saved to Personal.
 */
function readEntry(raw: unknown): Synced | null {
  if (typeof raw === "number") return { at: raw, place: PERSONAL, scope: USER_CHAT };
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const scope = readScope(value.scope);
  return typeof value.at === "number" && typeof value.place === "string" && scope
    ? { at: value.at, place: value.place, scope }
    : null;
}

/** The notes memory holds, by id. */
function readSynced(): Record<string, Synced> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(localStorage.getItem(SYNCED_KEY) ?? "{}");
  } catch {
    return {};
  }
  const synced: Record<string, Synced> = {};
  if (!parsed || typeof parsed !== "object") return synced;
  for (const [id, raw] of Object.entries(parsed)) {
    const entry = readEntry(raw);
    if (entry) synced[id] = entry;
  }
  return synced;
}

function writeSynced(change: (synced: Record<string, Synced>) => void) {
  const synced = readSynced();
  change(synced);
  try {
    localStorage.setItem(SYNCED_KEY, JSON.stringify(synced));
  } catch {
    // Storage unavailable: the next load saves the notes again, which stores nothing twice.
  }
}

const sameScope = (a: MemoryScope, b: MemoryScope) =>
  "space" in a ? "space" in b && a.space === b.space : "userChat" in b;

/**
 * The project memory of folder `cwd`: the engine project it lies in
 * (`engineProjects.ts` engineProjectOf). A folder the engine has in no
 * project is registered first, as a session's folder is
 * (`sessionMemory.ts` joinEngineProject); when the engine needs the owner to
 * choose which project it is, the note waits for that choice.
 */
async function projectMemory(cwd: string): Promise<MemoryScope> {
  const known = await engineProjectOf(cwd);
  if (known) return { space: known };
  const outcome = await registerEngineProject(cwd);
  if (outcome.kind === "registered") return { space: outcome.project };
  throw new Error(
    `memory has a project with this folder's git history (${outcome.candidates.join(", ")}) and needs you to say whether it is that project; a session opened in the folder asks`,
  );
}

/** The memory `place` is saved to. */
function placeMemory(place: NotePlace): Promise<MemoryScope> {
  switch (place.kind) {
    case "personal":
      return Promise.resolve(USER_CHAT);
    case "group":
      return chatGroupMemory(place.id);
    case "project":
      return projectMemory(place.cwd);
  }
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** One memory write at a time, in order: a note's forget never overtakes its save. */
let queue: Promise<void> = Promise.resolve();

function enqueue(task: () => Promise<void>): Promise<void> {
  queue = queue.then(task, task);
  return queue;
}

async function forgetConversation(id: string, scope: MemoryScope) {
  try {
    await deleteMemoryChat(noteConversation(id, scope), scope);
  } catch (error) {
    // Never saved, or already gone: nothing to forget.
    if (!(error instanceof ChatMemoryError && error.status === 404)) throw error;
  }
}

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The note's place now, from the Chat window's groups as they are now. */
const placeOf = (note: Note) => notePlace(note, loadChatState());

async function writeNote(note: Note) {
  const place = placeOf(note);
  try {
    const scope = await placeMemory(place);
    const before = readSynced()[note.id];
    await forgetConversation(note.id, scope);
    const turn = noteMemoryTurn(note);
    if (turn.text) await saveTurns(noteConversation(note.id, scope), [turn], scope);
    // Moved: saved in its new place above, only now forgotten in its old one.
    if (before && !sameScope(before.scope, scope)) await forgetConversation(note.id, before.scope);
    writeSynced((synced) => {
      synced[note.id] = { at: note.updatedAt, place: placeKey(place), scope };
    });
    clearError(ERROR_KEY);
  } catch (error) {
    reportError(
      ERROR_KEY,
      place.kind === "project" ? "Couldn't save a note to its project's memory" : "Couldn't save a note to chat memory",
      {
        say: `The note "${note.title || "Untitled"}" was not saved to memory. It is saved again the next time Notes opens.`,
        details: `"${note.title || "Untitled"}": ${said(error)}. It is saved again the next time Notes opens.`,
      },
    );
  }
}

/**
 * Saves `note` to the memory of its place once typing has paused
 * (`NOTE_MEMORY_DELAY_MS`); a later save replaces it.
 */
export function rememberNote(note: Note): void {
  const waiting = timers.get(note.id);
  if (waiting) clearTimeout(waiting);
  timers.set(
    note.id,
    setTimeout(() => {
      timers.delete(note.id);
      void enqueue(() => writeNote(note));
    }, NOTE_MEMORY_DELAY_MS),
  );
}

/** Takes a deleted note out of the memory it is in, and drops any save still waiting for it. */
export function forgetNote(id: string): Promise<void> {
  const waiting = timers.get(id);
  if (waiting) clearTimeout(waiting);
  timers.delete(id);
  return enqueue(async () => {
    try {
      // Never known to be saved: where every note went before places.
      await forgetConversation(id, readSynced()[id]?.scope ?? USER_CHAT);
      writeSynced((synced) => {
        delete synced[id];
      });
    } catch (error) {
      reportError(ERROR_KEY, "Couldn't take a deleted note out of memory", {
        say: "The deleted note may still show up in memory. Try again in a moment.",
        details: said(error),
      });
    }
  });
}

/**
 * Brings memory in line with the notes on this computer: saves each note
 * memory doesn't hold as it is now, in its place (made before notes went to
 * memory, edited or moved while a save failed, or saved to Personal before
 * places existed), and forgets each one memory holds that is gone.
 */
export function catchUpNotes(notes: readonly Note[]): void {
  const synced = readSynced();
  const chat = loadChatState();
  const here = new Set(notes.map((note) => note.id));
  for (const note of notes) {
    const held = synced[note.id];
    const stale = !held || held.at !== note.updatedAt || held.place !== placeKey(notePlace(note, chat));
    if (stale && !timers.has(note.id)) rememberNote(note);
  }
  for (const id of Object.keys(synced)) {
    if (!here.has(id)) void forgetNote(id);
  }
}
