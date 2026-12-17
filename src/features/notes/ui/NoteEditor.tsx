// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState } from "react";
import { File } from "../../../shared/ui/icons";
import { useMarkdownMode } from "../../sessions/ui/MarkdownModeToggle";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import type { RecentProject } from "../../projects/model/recents";
import type { Note } from "../notes";
import { insertSpoken } from "../noteDictation";
import { listNoteRevisions, recordNoteRevision, type NoteRevision } from "../model/noteRevisions";
import { isBlankNote } from "./noteEditing";
import { useNoteSave, useSaveOnUnmount } from "./useNoteSave";
import { useNoteCaret, useNoteImageDrop } from "./useNoteImageDrop";
import { NoteEditorHeader } from "./NoteEditorHeader";
import { NoteEditorBody, NoteModeTabs, type NoteViewTab } from "./NoteEditorBody";

type EditorProps = {
  recents: RecentProject[];
  activeCwd?: string;
  onSaved: (note: Note) => void;
  onDelete: (id: string) => void | Promise<void>;
  onAddToChat: (note: Note) => void;
};

/**
 * The Notes page's right side: the selected note's editor, or "Select a note".
 * Each note gets its own editor (keyed by id), so switching notes saves and
 * unmounts the last one.
 * Called by `NotesView` (NotesView.tsx); calls `NoteEditor`.
 */
export function NoteDetail({ note, ...props }: { note: Note | null } & EditorProps) {
  if (!note) {
    return (
      <div className="flex h-full min-w-0 flex-1 flex-col items-center justify-center px-6 text-center">
        <File className="mb-3 size-6 text-content/30" strokeWidth={1.75} />
        <p className="text-[13px] text-content/45">Select a note</p>
      </div>
    );
  }
  return <NoteEditor key={note.id} note={note} {...props} />;
}

/**
 * One note's editor: header, Preview/Source tabs and the body, wired to the
 * save queue (`useNoteSave`), image drops (`useNoteImageDrop`) and dictation.
 * Called by `NoteDetail`; calls `useNoteSave`, `useNoteCaret`,
 * `useNoteImageDrop`, `NoteEditorHeader`, `NoteModeTabs`, `NoteEditorBody`.
 */
function NoteEditor({
  note,
  recents,
  activeCwd,
  onSaved,
  onDelete,
  onAddToChat,
}: { note: Note } & EditorProps) {
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const blank = isBlankNote(note);
  const hasRichBlocks = /```(?:explainer|diagram|archify|widget|html-widget)\b/i.test(note.body);
  const [mdMode, setMdMode] = useMarkdownMode(note.id);
  const [pageView, setPageView] = useState<boolean>(hasRichBlocks);
  const mode: NoteViewTab = pageView ? "page" : mdMode;
  const setMode = (next: NoteViewTab) => {
    if (next === "page") {
      setPageView(true);
    } else {
      setPageView(false);
      setMdMode(next);
    }
  };
  const [revisions, setRevisions] = useState<NoteRevision[]>(() => listNoteRevisions(note.id));
  const save = useNoteSave(note, (saved) => {
    setRevisions(recordNoteRevision(saved.id, saved.title, saved.body));
    onSaved(saved);
  });
  const sourceFieldRef = useRef<HTMLTextAreaElement>(null);
  const { insertionRange, placeCaret } = useNoteCaret(sourceFieldRef, save.bodyRef);
  useOpenBlankInSource(blank, setMode);
  const drop = useNoteImageDrop({
    noteId: note.id,
    bodyRef: save.bodyRef,
    editNote: save.editNote,
    scheduleSave: save.scheduleSave,
    setSaveError: save.setSaveError,
    insertionRange,
    placeCaret,
  });
  useSaveOnUnmount(save.saveNow);

  const onDictateText = (text: string) => {
    const range = insertionRange();
    const typed = insertSpoken(save.bodyRef.current, range.start, range.end, text);
    save.change({ body: typed.value });
    placeCaret(typed.cursor);
  };

  const onSaveSnapshot = () => {
    setRevisions(recordNoteRevision(note.id, save.title, save.body, "Manual snapshot"));
  };

  const onRestoreRevision = (rev: NoteRevision) => {
    // Always preserve current state before restoring an older revision.
    recordNoteRevision(note.id, save.title, save.body, "Before restore");
    save.change({ title: rev.title, body: rev.body });
    setRevisions(listNoteRevisions(note.id));
  };

  const onAskFollowUp = (prompt: string) => {
    onAddToChat({
      ...note,
      title: save.title,
      body: prompt,
      tags: save.tags,
      sourceCwd: save.sourceCwd,
      chatGroup: save.chatGroup,
    });
  };

  return (
    <div
      ref={lockOverscroll}
      className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-none"
    >
      <div className="mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-5 px-5 py-6 sm:px-8 sm:py-8">
        <NoteEditorHeader
          note={note}
          shown={save}
          recents={recents}
          activeCwd={activeCwd}
          saveError={save.saveError}
          onChange={save.change}
          onCommitTitle={save.commitTitle}
          onMove={save.moveToProject}
          onMoveToGroup={save.moveToGroup}
          onAddToChat={onAddToChat}
          onDictateStart={() => setMode("source")}
          onDictateText={onDictateText}
          onDelete={() => save.remove(onDelete)}
          onRetry={save.retry}
          revisions={revisions}
          onSaveSnapshot={onSaveSnapshot}
          onRestoreRevision={onRestoreRevision}
        />
        <NoteModeTabs mode={mode} setMode={setMode} hasRichBlocks={hasRichBlocks} />
        <NoteEditorBody
          mode={mode}
          title={save.title}
          body={save.body}
          sourceCwd={save.sourceCwd}
          autoFocus={blank}
          sourceFieldRef={sourceFieldRef}
          dropZoneRef={drop.dropZoneRef}
          imageDrag={drop.imageDrag}
          imageBusy={drop.imageBusy}
          dragHandlers={drop.dragHandlers}
          onBeforeSurgicalApply={(label) =>
            setRevisions(recordNoteRevision(note.id, save.title, save.body, label))
          }
          onChange={(body) => save.change({ body })}
          onAskFollowUp={onAskFollowUp}
        />
      </div>
    </div>
  );
}

/**
 * New untitled notes open in source so typing isn't behind the preview. Runs
 * once, when the editor opens, with what it opened with.
 * Called by `NoteEditor`; calls `setMode`.
 */
function useOpenBlankInSource(
  blank: boolean,
  setMode: (mode: NoteViewTab) => void,
) {
  const opened = useRef({ blank, setMode });
  useEffect(() => {
    if (opened.current.blank) opened.current.setMode("source");
  }, []);
}
