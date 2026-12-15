// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { File, Trash2 } from "../../../shared/ui/icons";
import { formatRelativeTime } from "../../inbox/model/githubTasks";
import type { RecentProject } from "../../projects/model/recents";
import type { Note } from "../notes";
import { noteDraft, type NoteEdits } from "./noteEditing";
import { NoteDictateButton } from "./NoteDictateButton";
import { NoteTagsEditor } from "./NoteTagsEditor";
import { NotePlacePicker } from "./NotePlacePicker";

/** What the note editor shows now, with its unsaved edits. */
export type ShownNote = {
  title: string;
  body: string;
  tags: string[];
  sourceCwd?: string;
  chatGroup?: string;
};

type HeaderProps = {
  note: Note;
  shown: ShownNote;
  recents: RecentProject[];
  activeCwd?: string;
  saveError: string | null;
  onChange: (change: NoteEdits) => void;
  onCommitTitle: () => void;
  onMove: (path: string) => void;
  onMoveToGroup: (group: string) => void;
  onAddToChat: (note: Note) => void;
  onDictateStart: () => void;
  onDictateText: (text: string) => void;
  onDelete: () => void;
  onRetry: () => void;
};

/**
 * The note editor's header: the note's slug and the memory it is kept in (its
 * project or a chat group, with the move menus), the title, when it was
 * updated, its tags, the actions and any save error.
 * Called by `NoteEditor` (NoteEditor.tsx); calls `NotePlacePicker`,
 * `NoteTitleField`, `NoteTagsEditor`, `NoteEditorActions`, `NoteSaveError`.
 */
export function NoteEditorHeader(props: HeaderProps) {
  const { note, shown, recents, activeCwd, saveError, onChange } = props;
  const time = formatRelativeTime(new Date(note.updatedAt).toISOString());
  return (
    <header className="flex flex-col gap-3">
      <div className="flex min-w-0 items-center gap-2 text-[12px] text-content/50">
        <File className="size-3.5 shrink-0" strokeWidth={1.75} />
        <span>Note</span>
        {note.slug ? (
          <span className="min-w-0 truncate">{note.slug}</span>
        ) : null}
        <NotePlacePicker
          sourceCwd={shown.sourceCwd}
          chatGroup={shown.chatGroup}
          recents={recents}
          activeCwd={activeCwd}
          onMoveToGroup={props.onMoveToGroup}
          onMoveToProject={props.onMove}
        />
      </div>
      <NoteTitleField
        title={shown.title}
        onChange={(title) => onChange({ title })}
        onCommit={props.onCommitTitle}
      />
      {time ? (
        <div className="text-[12px] text-content/50">Updated {time}</div>
      ) : null}
      <NoteTagsEditor tags={shown.tags} onChange={(tags) => onChange({ tags })} />
      <NoteEditorActions
        canAddToChat={Boolean(shown.body.trim())}
        onAddToChat={() => props.onAddToChat(noteDraft(note, shown))}
        onDictateStart={props.onDictateStart}
        onDictateText={props.onDictateText}
        onDelete={props.onDelete}
      />
      {saveError ? (
        <NoteSaveError error={saveError} onRetry={props.onRetry} />
      ) : null}
    </header>
  );
}

/**
 * The note's title field: Enter leaves it, and leaving it saves.
 * Called by `NoteEditorHeader`; calls nothing.
 */
function NoteTitleField({
  title,
  onChange,
  onCommit,
}: {
  title: string;
  onChange: (title: string) => void;
  onCommit: () => void;
}) {
  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    event.currentTarget.blur();
  };
  return (
    <input
      value={title}
      onChange={(event) => onChange(event.target.value)}
      onBlur={onCommit}
      onKeyDown={onKeyDown}
      aria-label="Note title"
      className="w-full border-0 bg-transparent p-0 text-[20px] font-semibold leading-tight text-content outline-none placeholder:text-content/35"
      placeholder="Untitled"
    />
  );
}

/**
 * The note's actions: Add to chat (not for an empty note), Dictate and Delete.
 * Called by `NoteEditorHeader`; calls `NoteDictateButton`.
 */
function NoteEditorActions({
  canAddToChat,
  onAddToChat,
  onDictateStart,
  onDictateText,
  onDelete,
}: {
  canAddToChat: boolean;
  onAddToChat: () => void;
  onDictateStart: () => void;
  onDictateText: (text: string) => void;
  onDelete: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2.5 pt-1">
      <button
        type="button"
        disabled={!canAddToChat}
        onClick={onAddToChat}
        className="btn btn-primary btn-sm shrink-0 whitespace-nowrap !px-3.5"
      >
        Add to chat
      </button>
      <NoteDictateButton onStart={onDictateStart} onText={onDictateText} />
      <button
        type="button"
        onClick={onDelete}
        className="btn btn-ghost btn-sm shrink-0 whitespace-nowrap !px-3.5 text-content/75 hover:text-red-400"
      >
        <Trash2 className="size-3.5 shrink-0" strokeWidth={1.75} />
        <span>Delete</span>
      </button>
    </div>
  );
}

/**
 * The failed-save message with its Retry button.
 * Called by `NoteEditorHeader`; calls nothing.
 */
function NoteSaveError({
  error,
  onRetry,
}: {
  error: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex items-center gap-2 text-[12px] text-red-400/90"
    >
      <span>Could not save note: {error}</span>
      <button
        type="button"
        onClick={onRetry}
        className="shrink-0 underline hover:no-underline"
      >
        Retry
      </button>
    </div>
  );
}
