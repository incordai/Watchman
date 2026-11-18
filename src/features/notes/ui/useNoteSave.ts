// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef, useState } from "react";
import { noteTitle, upsertNote, type Note } from "../notes";
import {
  noteErrorText,
  noteSaveRequest,
  remainingEdits,
  type NoteEdits,
  type PlaceChange,
} from "./noteEditing";
import { enqueueNoteSave } from "./noteSaveQueue";

/** How long the editor waits after the last keystroke before saving. */
const SAVE_DELAY_MS = 400;

/**
 * The editor's unsaved edits over `note` and an unsaved move of its place (a
 * project or a chat group), kept in state for rendering and in refs for the
 * saves that read them later.
 * Called by `useNoteSave`; calls nothing.
 */
function useNoteEdits(note: Note) {
  const [edits, setEdits] = useState<NoteEdits>({});
  const body = edits.body ?? note.body;
  // Keep only an unsaved choice locally so completed moves survive reopening.
  const [projectChange, setProjectChange] = useState<PlaceChange | null>(null);
  const editsRef = useRef(edits);
  const bodyRef = useRef(body);
  const projectChangeRef = useRef(projectChange);
  const noteRef = useRef(note);
  bodyRef.current = body;
  noteRef.current = note;

  const editNote = useCallback((change: NoteEdits) => {
    const next = { ...editsRef.current, ...change };
    editsRef.current = next;
    if (change.body !== undefined) bodyRef.current = change.body;
    setEdits(next);
  }, []);

  return {
    title: edits.title ?? note.title,
    body,
    tags: edits.tags ?? note.tags,
    sourceCwd: projectChange && "path" in projectChange ? projectChange.path : note.sourceCwd,
    chatGroup: shownGroup(projectChange, note.chatGroup),
    setEdits,
    setProjectChange,
    editsRef,
    bodyRef,
    projectChangeRef,
    noteRef,
    editNote,
  };
}

/**
 * The chat group the editor shows: an unsaved move's, none after a move to a
 * project (which clears it), else the saved one.
 * Called by `useNoteEdits`; calls nothing.
 */
function shownGroup(change: PlaceChange | null, saved: string | undefined): string | undefined {
  if (!change) return saved;
  return "group" in change ? change.group : undefined;
}

type NoteEditsState = ReturnType<typeof useNoteEdits>;

/**
 * The save itself: sends what differs from the saved note (`noteSaveRequest`)
 * and, once saved, clears only the edits that save carried. Skipped after
 * Delete. A failure is shown and the edits are kept.
 * Called by `useNoteSave`; calls `upsertNote`, `noteSaveRequest`, `remainingEdits`.
 */
function usePersistNote(
  state: NoteEditsState,
  onSaved: (note: Note) => void,
  setSaveError: (error: string | null) => void,
) {
  const { editsRef, bodyRef, projectChangeRef, noteRef, setEdits, setProjectChange } = state;
  const skipSave = useRef(false);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  const acceptSaved = useCallback(
    (saved: Note, sent: NoteEdits, sentProject: PlaceChange | null) => {
      noteRef.current = saved;
      const remaining = remainingEdits(editsRef.current, sent);
      editsRef.current = remaining;
      bodyRef.current = remaining.body ?? saved.body;
      setEdits(remaining);
      if (projectChangeRef.current === sentProject) {
        projectChangeRef.current = null;
        setProjectChange(null);
      }
      setSaveError(null);
    },
    [noteRef, editsRef, bodyRef, projectChangeRef, setEdits, setProjectChange, setSaveError],
  );

  const persist = useCallback(
    async (latest?: Note) => {
      if (skipSave.current) return;
      const current = latest ?? noteRef.current;
      const changes = editsRef.current;
      const nextProject = projectChangeRef.current;
      const request = noteSaveRequest(current, changes, nextProject);
      if (!request) {
        acceptSaved(current, changes, nextProject);
        return current;
      }
      try {
        const saved = await upsertNote(request);
        acceptSaved(saved, changes, nextProject);
        onSavedRef.current(saved);
        return saved;
      } catch (err: unknown) {
        setSaveError(noteErrorText(err));
        return current;
      }
    },
    [noteRef, editsRef, projectChangeRef, acceptSaved, setSaveError],
  );

  return { persist, skipSave };
}

/**
 * Saving now (through the note's save queue) or 400 ms after the last change.
 * Called by `useNoteSave`; calls `enqueueNoteSave`.
 */
function useSaveTimer(noteId: string, persist: (latest?: Note) => Promise<Note | void>) {
  const saveTimer = useRef<number | null>(null);

  const saveNow = useCallback(() => {
    if (saveTimer.current != null) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    return enqueueNoteSave(noteId, persist);
  }, [noteId, persist]);

  const scheduleSave = useCallback(() => {
    if (saveTimer.current != null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      void saveNow();
    }, SAVE_DELAY_MS);
  }, [saveNow]);

  return { saveTimer, saveNow, scheduleSave };
}

/**
 * The note editor's unsaved edits and their saving: edits are kept locally,
 * saved 400 ms after the last change (or at once on blur, a move to another
 * project or chat group, or unmount), one save at a time per note through `enqueueNoteSave`.
 * Called by `NoteEditor` (NoteEditor.tsx); calls `useNoteEdits`,
 * `usePersistNote`, `useSaveTimer`, `enqueueNoteSave`.
 */
export function useNoteSave(note: Note, onSaved: (note: Note) => void) {
  const state = useNoteEdits(note);
  const [saveError, setSaveError] = useState<string | null>(null);
  const { persist, skipSave } = usePersistNote(state, onSaved, setSaveError);
  const { saveTimer, saveNow, scheduleSave } = useSaveTimer(note.id, persist);
  const { title, body, editNote } = state;

  return {
    title,
    body,
    tags: state.tags,
    sourceCwd: state.sourceCwd,
    chatGroup: state.chatGroup,
    saveError,
    setSaveError,
    bodyRef: state.bodyRef,
    editNote,
    saveNow,
    scheduleSave,
    /** A field changed: keep the edit and save once typing pauses. */
    change: (next: NoteEdits) => {
      editNote(next);
      scheduleSave();
    },
    /** The title lost focus: fill an empty title from the body and save now. */
    commitTitle: () => {
      const next = title.trim() || noteTitle(body);
      if (next !== title) editNote({ title: next });
      void saveNow();
    },
    /** A project was picked in the move menu: save the move now. */
    moveToProject: (path: string) => {
      const move = { path };
      state.projectChangeRef.current = move;
      state.setProjectChange(move);
      void saveNow();
    },
    /** A chat group was picked as the note's place (`NotePlacePicker`): save the move now. */
    moveToGroup: (group: string) => {
      const move = { group };
      state.projectChangeRef.current = move;
      state.setProjectChange(move);
      void saveNow();
    },
    /** Delete: no more saves of this note, then remove it after those queued. */
    remove: (onDelete: (id: string) => void | Promise<void>) => {
      skipSave.current = true;
      if (saveTimer.current != null) window.clearTimeout(saveTimer.current);
      void enqueueNoteSave(note.id, () => onDelete(note.id));
    },
    /** Retry after a failed save. */
    retry: () => {
      setSaveError(null);
      void saveNow();
    },
  };
}

/**
 * Saves what is still unsaved when the editor goes away (closed, or another
 * note opened).
 * Called by `NoteEditor` (NoteEditor.tsx); calls `saveNow`.
 */
export function useSaveOnUnmount(saveNow: () => Promise<void>) {
  useEffect(() => {
    return () => {
      void saveNow();
    };
  }, [saveNow]);
}
