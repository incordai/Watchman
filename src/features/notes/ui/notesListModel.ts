// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { noteSourceProject, type Note } from "../notes";

/**
 * The notes matching the filter box: title, body, slug, a tag (with or without
 * its #) or the source project's name, ignoring case. An empty filter keeps all.
 * Called by `NotesView`; calls `noteSourceProject`.
 */
export function filterNotes(notes: Note[], query: string): Note[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return notes;
  return notes.filter((note) => {
    const project = noteSourceProject(note.sourceCwd)?.toLowerCase() ?? "";
    return (
      note.title.toLowerCase().includes(needle) ||
      note.body.toLowerCase().includes(needle) ||
      note.slug.toLowerCase().includes(needle) ||
      note.tags.some((tag) => tag.includes(needle.replace(/^#/, ""))) ||
      project.includes(needle)
    );
  });
}

/**
 * The note to show first: the remembered one while it is still cached, else
 * the newest cached note, else the remembered id.
 * Called by `useNotes`'s first render; calls nothing.
 */
export function initialSelectedId(
  cached: Note[] | null,
  remembered: string | null,
): string | null {
  return (
    cached?.find((note) => note.id === remembered)?.id ??
    cached?.[0]?.id ??
    remembered
  );
}

/**
 * The note to keep selected after a reload: the current (or remembered) one
 * when it is still there, else the newest.
 * Called by `useNotes`'s refresh; calls nothing.
 */
export function keptSelectedId(
  next: Note[],
  current: string | null,
  remembered: string | null,
): string | null {
  const preferred = current ?? remembered;
  if (preferred && next.some((note) => note.id === preferred)) {
    return preferred;
  }
  return next[0]?.id ?? null;
}

/**
 * The list with a just-saved note in its place, newest first (ties by id).
 * Called by `useNotes`'s onSaved; calls nothing.
 */
export function withSavedNote(current: Note[], note: Note): Note[] {
  const next = current.map((item) => (item.id === note.id ? note : item));
  next.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  return next;
}
