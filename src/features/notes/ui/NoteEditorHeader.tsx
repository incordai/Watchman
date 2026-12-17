// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Clock, File, RotateCcw, Share, Trash2 } from "../../../shared/ui/icons";
import { formatRelativeTime } from "../../inbox/model/githubTasks";
import type { RecentProject } from "../../projects/model/recents";
import type { Note } from "../notes";
import { buildStandaloneExplainerHtml, parseExplainerFromNote } from "../model/explainerPage";
import { revisionLineDelta, type NoteRevision } from "../model/noteRevisions";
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
  revisions?: NoteRevision[];
  onSaveSnapshot?: () => void;
  onRestoreRevision?: (rev: NoteRevision) => void;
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
        title={shown.title}
        body={shown.body}
        revisions={props.revisions ?? []}
        onSaveSnapshot={props.onSaveSnapshot}
        onRestoreRevision={props.onRestoreRevision}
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
  title,
  body,
  revisions,
  onSaveSnapshot,
  onRestoreRevision,
}: {
  canAddToChat: boolean;
  onAddToChat: () => void;
  onDictateStart: () => void;
  onDictateText: (text: string) => void;
  onDelete: () => void;
  title: string;
  body: string;
  revisions: NoteRevision[];
  onSaveSnapshot?: () => void;
  onRestoreRevision?: (rev: NoteRevision) => void;
}) {
  const [historyOpen, setHistoryOpen] = useState(false);

  const exportHtml = () => {
    const doc = parseExplainerFromNote(title || "Untitled Page", body);
    const html = buildStandaloneExplainerHtml(doc);
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(title || "watchman-page").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.html`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="relative flex flex-wrap items-center gap-2 pt-1">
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
        disabled={!canAddToChat}
        onClick={exportHtml}
        title="Export as portable standalone HTML page"
        className="btn btn-ghost btn-sm shrink-0 whitespace-nowrap !px-3 text-content/75 hover:text-content disabled:opacity-40"
      >
        <Share className="size-3.5 shrink-0" strokeWidth={1.75} />
        <span>Export HTML</span>
      </button>
      {onRestoreRevision ? (
        <button
          type="button"
          onClick={() => setHistoryOpen((v) => !v)}
          title="View & restore revision history"
          className={`btn btn-ghost btn-sm shrink-0 whitespace-nowrap !px-3 ${
            historyOpen ? "bg-content/10 text-content" : "text-content/75 hover:text-content"
          }`}
        >
          <Clock className="size-3.5 shrink-0" strokeWidth={1.75} />
          <span>History{revisions.length > 0 ? ` (${revisions.length})` : ""}</span>
        </button>
      ) : null}
      <button
        type="button"
        onClick={onDelete}
        className="btn btn-ghost btn-sm shrink-0 whitespace-nowrap !px-3.5 text-content/75 hover:text-red-400"
      >
        <Trash2 className="size-3.5 shrink-0" strokeWidth={1.75} />
        <span>Delete</span>
      </button>

      {historyOpen && onRestoreRevision ? (
        <div className="absolute left-0 top-full z-30 mt-2 w-[340px] max-w-[92vw] rounded-xl border border-stroke bg-background-base/95 p-3 shadow-2xl backdrop-blur-xl">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[12px] font-semibold text-content">Revision History</span>
            {onSaveSnapshot ? (
              <button
                type="button"
                onClick={onSaveSnapshot}
                className="rounded-md border border-stroke px-2 py-0.5 text-[11px] text-accent hover:bg-accent/10"
              >
                Save snapshot
              </button>
            ) : null}
          </div>
          {revisions.length === 0 ? (
            <p className="py-3 text-center text-[11.5px] text-content/45">
              No snapshots yet. Snapshots are saved automatically as you edit.
            </p>
          ) : (
            <div className="max-h-[240px] space-y-1.5 overflow-y-auto">
              {revisions.map((rev) => {
                const delta = revisionLineDelta(rev.body, body);
                return (
                  <div
                    key={rev.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-stroke/70 bg-content/[0.03] px-2.5 py-2 text-[11.5px]"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-content">
                        {rev.label ?? rev.title ?? "Snapshot"}
                      </div>
                      <div className="text-[10.5px] text-content/50">
                        {new Date(rev.savedAt).toLocaleString()} · +{delta.added}/-{delta.removed} lines
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onRestoreRevision(rev);
                        setHistoryOpen(false);
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-stroke px-2 py-1 text-[11px] text-content/80 hover:border-accent/60 hover:text-accent"
                    >
                      <RotateCcw className="size-3" />
                      Restore
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : null}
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
