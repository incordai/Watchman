// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { getCurrentWebview, type DragDropEvent } from "@tauri-apps/api/webview";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type RefObject,
} from "react";
import {
  insertNoteImagesMarkdown,
  saveNoteImagesFromFiles,
  saveNoteImagesFromPaths,
  type NoteImageAsset,
} from "../noteImages";
import { noteErrorText, type NoteEdits } from "./noteEditing";
import { hasDroppedFiles, isRepeatDrop, overDropZone } from "./noteDropZone";

/** A range of the note's source text. */
export type TextRange = { start: number; end: number };

/**
 * Where typed-in text goes: the source field's selection, else the end of the
 * body; and putting the caret back after an insert.
 * Called by `NoteEditor` (NoteEditor.tsx); calls nothing.
 */
export function useNoteCaret(
  sourceFieldRef: RefObject<HTMLTextAreaElement | null>,
  bodyRef: RefObject<string>,
) {
  const insertionRange = useCallback((): TextRange => {
    const field = sourceFieldRef.current;
    if (!field) {
      const end = bodyRef.current.length;
      return { start: end, end };
    }
    return {
      start: field.selectionStart,
      end: field.selectionEnd,
    };
  }, [sourceFieldRef, bodyRef]);

  const placeCaret = useCallback(
    (cursor: number) => {
      window.requestAnimationFrame(() => {
        const field = sourceFieldRef.current;
        if (!field) return;
        field.focus();
        field.setSelectionRange(cursor, cursor);
      });
    },
    [sourceFieldRef],
  );

  return { insertionRange, placeCaret };
}

type ImageDropOptions = {
  noteId: string;
  bodyRef: RefObject<string>;
  editNote: (change: NoteEdits) => void;
  scheduleSave: () => void;
  setSaveError: (error: string | null) => void;
  insertionRange: () => TextRange;
  placeCaret: (cursor: number) => void;
};

/**
 * Images dropped on the note's body, from the desktop (the webview's drag
 * events, file paths) or the page (browser files): each is saved beside the
 * note and its markdown inserted at the caret. Shows the drop highlight and
 * the busy state while saving.
 * Called by `NoteEditor` (NoteEditor.tsx); calls `useWebviewImageDrop`,
 * `saveNoteImagesFromPaths`, `saveNoteImagesFromFiles`, `insertNoteImagesMarkdown`.
 */
export function useNoteImageDrop(options: ImageDropOptions) {
  const { noteId, bodyRef, editNote, scheduleSave, setSaveError } = options;
  const { insertionRange, placeCaret } = options;
  const [imageDrag, setImageDrag] = useState(false);
  const [imageBusy, setImageBusy] = useState(false);
  const dropZoneRef = useRef<HTMLDivElement>(null);
  const lastDropAt = useRef(0);

  const addDroppedImages = useCallback(
    async (load: () => Promise<NoteImageAsset[]>, range: TextRange) => {
      setImageBusy(true);
      setImageDrag(false);
      try {
        const images = await load();
        const inserted = insertNoteImagesMarkdown(
          bodyRef.current,
          range.start,
          range.end,
          images,
        );
        editNote({ body: inserted.value });
        setSaveError(null);
        scheduleSave();
        placeCaret(inserted.cursor);
      } catch (err: unknown) {
        setSaveError(noteErrorText(err));
      } finally {
        setImageBusy(false);
      }
    },
    [bodyRef, editNote, scheduleSave, setSaveError, placeCaret],
  );

  const onWebviewDrag = useCallback(
    (payload: DragDropEvent) => {
      if (payload.type === "leave") {
        setImageDrag(false);
        return;
      }
      const { x, y } = payload.position;
      const over = overDropZone(dropZoneRef.current, x, y, window);
      if (payload.type === "enter" || payload.type === "over") {
        setImageDrag(over);
        return;
      }
      if (payload.type !== "drop") return;
      setImageDrag(false);
      if (!over || isRepeatDrop(lastDropAt.current, Date.now())) return;
      lastDropAt.current = Date.now();
      const range = insertionRange();
      const paths = payload.paths;
      void addDroppedImages(() => saveNoteImagesFromPaths(noteId, paths), range);
    },
    [addDroppedImages, insertionRange, noteId],
  );
  useWebviewImageDrop(onWebviewDrag);

  const dragHandlers = {
    onDragOver: (event: ReactDragEvent<HTMLDivElement>) => {
      if (!hasDroppedFiles(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setImageDrag(true);
    },
    onDragLeave: (event: ReactDragEvent<HTMLDivElement>) => {
      const next = event.relatedTarget as Node | null;
      if (next && event.currentTarget.contains(next)) return;
      setImageDrag(false);
    },
    onDrop: (event: ReactDragEvent<HTMLDivElement>) => {
      if (!hasDroppedFiles(event.dataTransfer)) return;
      event.preventDefault();
      setImageDrag(false);
      if (isRepeatDrop(lastDropAt.current, Date.now())) return;
      lastDropAt.current = Date.now();
      const files = [...event.dataTransfer.files];
      if (files.length === 0) return;
      const range = insertionRange();
      void addDroppedImages(() => saveNoteImagesFromFiles(noteId, files), range);
    },
  };

  return { dropZoneRef, imageDrag, imageBusy, dragHandlers };
}

/**
 * Listens to the webview's drag-and-drop events (files dragged in from the
 * desktop) while mounted, and again whenever `onDrag` changes.
 * Called by `useNoteImageDrop`; calls `getCurrentWebview().onDragDropEvent`.
 */
function useWebviewImageDrop(onDrag: (payload: DragDropEvent) => void) {
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent((event) => onDrag(event.payload))
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [onDrag]);
}
