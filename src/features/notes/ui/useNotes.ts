// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef, useState } from "react";
import {
  createNote,
  deleteNote,
  loadNotes,
  NOTES_CHANGED_EVENT,
  peekNotes,
  type Note,
} from "../notes";
import { looksLikeProject } from "../../projects/model/recents";
import { noteErrorText } from "./noteEditing";
import { initialSelectedId, keptSelectedId, withSavedNote } from "./notesListModel";

// The note last open, so Notes reopens on it.
let rememberedNoteId: string | null = null;

/**
 * The Notes page's notes and which is selected: shown from the cache at once,
 * reloaded on open and whenever notes change (`NOTES_CHANGED_EVENT`), with
 * create, delete and saved-note updates. Remembers the open note for next time.
 * Called by `NotesView` (NotesView.tsx); calls `loadNotes`, `createNote`,
 * `deleteNote`, `peekNotes` and the list model helpers.
 */
export function useNotes() {
  const [notes, setNotes] = useState<Note[]>(() => peekNotes() ?? []);
  const [loading, setLoading] = useState(() => peekNotes() === null);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    initialSelectedId(peekNotes(), rememberedNoteId),
  );
  const [creating, setCreating] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const next = await loadNotes(true);
      setNotes(next);
      setError(null);
      setSelectedId((current) => keptSelectedId(next, current, rememberedNoteId));
    } catch (err: unknown) {
      setError(noteErrorText(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    window.addEventListener(NOTES_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(NOTES_CHANGED_EVENT, refresh);
  }, [refresh]);

  useEffect(() => {
    rememberedNoteId = selectedId;
  }, [selectedId]);

  /**
   * A new "Untitled" note kept where Notes was opened from: in the chat group
   * `made.chatGroup` (Notes opened from the Chat tab), else in the open
   * project when there is one; then `onCreated`.
   */
  const create = async (
    made: { cwd?: string; chatGroup?: string; title?: string; body?: string; tags?: string[] },
    onCreated: () => void,
  ) => {
    if (creating) return;
    setCreating(true);
    try {
      const { cwd, chatGroup, title, body, tags } = made;
      const note = await createNote({
        title: title ?? "Untitled",
        body: body ?? "",
        ...(tags ? { tags } : {}),
        ...(chatGroup ? { chatGroup } : cwd && looksLikeProject(cwd) ? { sourceCwd: cwd } : {}),
      });
      setNotes(await loadNotes(true));
      setSelectedId(note.id);
      onCreated();
    } catch (err: unknown) {
      setError(noteErrorText(err));
    } finally {
      setCreating(false);
    }
  };

  /** A note's editor saved it: put it in its place in the list. */
  const onSaved = (note: Note) => {
    setNotes((current) => withSavedNote(current, note));
  };

  /** Delete a note; the newest is selected when it was the open one. */
  const onDelete = async (id: string) => {
    try {
      await deleteNote(id);
      const next = await loadNotes(true);
      setNotes(next);
      setSelectedId((current) => {
        if (current !== id) return current;
        return next[0]?.id ?? null;
      });
    } catch (err: unknown) {
      setError(noteErrorText(err));
    }
  };

  return {
    notes,
    loading,
    error,
    selectedId,
    setSelectedId,
    creating,
    create,
    onSaved,
    onDelete,
  };
}

/**
 * Escape anywhere closes Notes (and goes no further).
 * Called by `NotesView` (NotesView.tsx); calls `onClose`.
 */
export function useEscapeToClose(onClose: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
