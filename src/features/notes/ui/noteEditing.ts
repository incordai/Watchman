// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { noteTitle, type Note, type NoteUpsert } from "../notes";

/** The unsaved changes the note editor holds over the saved note. */
export type NoteEdits = Partial<Pick<Note, "title" | "body" | "tags">>;

/** A project move the editor has picked but not yet saved. */
export type ProjectChange = { path: string };

/**
 * A move of the note's place (`notePlace.ts`) the editor has picked but not
 * yet saved: to a project's memory, or to a chat group's (a workspace id).
 */
export type PlaceChange = ProjectChange | { group: string };

/**
 * Whether two tag lists hold the same tags in the same order.
 * Called by `noteSaveRequest` here and by `NoteTagsEditor`; calls nothing.
 */
export function sameTags(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    left.every((tag, index) => tag === right[index])
  );
}

/**
 * A new, untouched note: no body and the default title. It opens in source.
 * Called by `NoteEditor` (NoteEditor.tsx); calls nothing.
 */
export function isBlankNote(note: Note): boolean {
  return !note.body.trim() && note.title === "Untitled";
}

/**
 * What to send to `upsertNote` for `current` with `changes` and an unsaved
 * place move, or null when nothing differs from `current`. An empty title
 * falls back to the body's first line (`noteTitle`). A move to a project
 * also clears the note's chat group, so it is kept in that project's memory.
 * Called by `useNoteSave`'s persist (useNoteSave.ts); calls `noteTitle`,
 * `sameTags`, `placeRequest`.
 */
export function noteSaveRequest(
  current: Note,
  changes: NoteEdits,
  place: PlaceChange | null,
): NoteUpsert | null {
  const body = changes.body ?? current.body;
  const title = (changes.title ?? current.title).trim() || noteTitle(body);
  const tags = changes.tags ?? current.tags;
  const moved = place ? placeRequest(current, place) : null;
  if (
    title === current.title &&
    body === current.body &&
    sameTags(tags, current.tags) &&
    !moved
  ) {
    return null;
  }
  return {
    id: current.id,
    title,
    body,
    tags,
    ...moved,
  };
}

/**
 * The fields that move `current` to `place`, or null when it is there already.
 * Called by `noteSaveRequest`; calls nothing.
 */
function placeRequest(current: Note, place: PlaceChange): Pick<NoteUpsert, "sourceCwd" | "chatGroup"> | null {
  if ("group" in place) return place.group === current.chatGroup ? null : { chatGroup: place.group };
  if (place.path === current.sourceCwd && !current.chatGroup) return null;
  return { sourceCwd: place.path, ...(current.chatGroup ? { chatGroup: "" } : {}) };
}

/**
 * The edits still unsaved once a save of `sent` finished: a completed save
 * only clears the edits included in that request, so typing during the save
 * is kept.
 * Called by `useNoteSave`'s acceptSaved (useNoteSave.ts); calls nothing.
 */
export function remainingEdits(latest: NoteEdits, sent: NoteEdits): NoteEdits {
  const remaining = { ...latest };
  if (remaining.title === sent.title) delete remaining.title;
  if (remaining.body === sent.body) delete remaining.body;
  if (remaining.tags === sent.tags) delete remaining.tags;
  return remaining;
}

/**
 * The note as the editor shows it now, for "Add to chat".
 * Called by `NoteEditorActions` (NoteEditorHeader.tsx); calls `noteTitle`.
 */
export function noteDraft(
  note: Note,
  shown: { title: string; body: string; tags: string[]; sourceCwd?: string; chatGroup?: string },
): Note {
  return {
    ...note,
    title: shown.title.trim() || noteTitle(shown.body),
    body: shown.body,
    tags: shown.tags,
    sourceCwd: shown.sourceCwd,
    chatGroup: shown.chatGroup,
  };
}

/**
 * An error's text for the Notes page's messages.
 * Called by `useNotes`, `useNoteSave` and `useNoteImageDrop`; calls nothing.
 */
export function noteErrorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
