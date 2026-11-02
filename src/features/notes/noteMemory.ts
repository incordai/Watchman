import { ChatMemoryError, deleteMemoryChat, saveTurns, USER_CHAT, type SavedTurn } from "../chat/model/chatMemory";
import { clearError, reportError } from "../notifications/model/errorNotices";
import type { Note } from "./notes";

/*
 * Notes in the owner's chat memory (the owner, 2026-11-02: "keep notes in
 * chat personal memory, not in project"). Each note is one conversation in
 * the local user's own chat (`USER_CHAT`, engine `user_chat`), which no
 * project read ever reaches, so the Chat window's replies can draw on it
 * (`chatMemory.ts` recallChatMemory searches the whole user chat).
 *
 * Its id starts with `wnote-`, not the chat history's `wchat-`, so it never
 * shows as a chat in the Chat window's list (`listMemoryChats` filters by
 * prefix). A note's saved text replaces its last one: the old conversation is
 * forgotten, then the note as it is now is saved, under a turn id made from
 * its `updatedAt`, so a re-sent save stores nothing twice.
 *
 * Called by `notes.ts`: `upsertNote` (rememberNote), `deleteNote` (forgetNote)
 * and `loadNotes` (catchUpNotes, which also saves notes made before this
 * existed and retries a save that failed). Sibling: the Chat window saves its
 * own turns the same way (`chat/ui/ChatPage.tsx` through `saveTurns`).
 */

export const NOTE_MEMORY_PREFIX = "wnote-";
/** How long typing must pause before a note goes to memory: not every keystroke. */
export const NOTE_MEMORY_DELAY_MS = 3000;

const SYNCED_KEY = "watchman.notes.inMemory";
const ERROR_KEY = "notes:memory";

export const noteConversation = (id: string) => `${NOTE_MEMORY_PREFIX}${id}`;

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

/** The notes memory holds, by id, with the `updatedAt` it holds them at. */
function readSynced(): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SYNCED_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function writeSynced(change: (synced: Record<string, number>) => void) {
  const synced = readSynced();
  change(synced);
  try {
    localStorage.setItem(SYNCED_KEY, JSON.stringify(synced));
  } catch {
    // Storage unavailable: the next load saves the notes again, which stores nothing twice.
  }
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** One memory write at a time, in order: a note's forget never overtakes its save. */
let queue: Promise<void> = Promise.resolve();

function enqueue(task: () => Promise<void>): Promise<void> {
  queue = queue.then(task, task);
  return queue;
}

async function forgetConversation(id: string) {
  try {
    await deleteMemoryChat(noteConversation(id), USER_CHAT);
  } catch (error) {
    // Never saved, or already gone: nothing to forget.
    if (!(error instanceof ChatMemoryError && error.status === 404)) throw error;
  }
}

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function writeNote(note: Note) {
  try {
    await forgetConversation(note.id);
    const turn = noteMemoryTurn(note);
    if (turn.text) await saveTurns(noteConversation(note.id), [turn], USER_CHAT);
    writeSynced((synced) => {
      synced[note.id] = note.updatedAt;
    });
    clearError(ERROR_KEY);
  } catch (error) {
    reportError(
      ERROR_KEY,
      "Couldn't save a note to chat memory",
      `"${note.title || "Untitled"}": ${said(error)}. It is saved again the next time Notes opens.`,
    );
  }
}

/** Saves `note` to chat memory once typing has paused (`NOTE_MEMORY_DELAY_MS`); a later save replaces it. */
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

/** Takes a deleted note out of chat memory, and drops any save still waiting for it. */
export function forgetNote(id: string): Promise<void> {
  const waiting = timers.get(id);
  if (waiting) clearTimeout(waiting);
  timers.delete(id);
  return enqueue(async () => {
    try {
      await forgetConversation(id);
      writeSynced((synced) => {
        delete synced[id];
      });
    } catch (error) {
      reportError(ERROR_KEY, "Couldn't take a deleted note out of chat memory", said(error));
    }
  });
}

/**
 * Brings chat memory in line with the notes on this computer: saves each note
 * memory doesn't hold as it is now (made before notes went to memory, or a
 * save that failed), and forgets each one memory holds that is gone.
 */
export function catchUpNotes(notes: readonly Note[]): void {
  const synced = readSynced();
  const here = new Set(notes.map((note) => note.id));
  for (const note of notes) {
    if (synced[note.id] !== note.updatedAt && !timers.has(note.id)) rememberNote(note);
  }
  for (const id of Object.keys(synced)) {
    if (!here.has(id)) void forgetNote(id);
  }
}
