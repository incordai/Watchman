// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState } from "react";
import { LoaderCircle, Plus, Search } from "../../../shared/ui/icons";
import { useDragResize } from "../../../shared/hooks/useDragResize";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { useTabGroupLogos } from "../../projects/hooks/useTabGroupLogos";
import {
  loadTabGroupColors,
  loadTabGroupCustomColors,
  loadTabGroupMascots,
} from "../../workspace/model/tabGroups";
import type { Note } from "../notes";
import { NoteCard } from "./NoteCard";

const MIN_WIDTH = 240;
const MAX_WIDTH = 420;
const DEFAULT_WIDTH = 280;

// The list's width the last time it was resized, kept while the app runs.
let rememberedWidth = DEFAULT_WIDTH;

type NotesListProps = {
  /** The phone drawer's class (`usePhoneSplit().listClass`). */
  listClass: string;
  query: string;
  onQuery: (query: string) => void;
  creating: boolean;
  onCreate: () => void;
  error: string | null;
  loading: boolean;
  notes: Note[];
  visible: Note[];
  /** The open note's id, when there is one. */
  activeId: string | undefined;
  onSelect: (id: string) => void;
};

/**
 * The Notes page's resizable left pane: the filter, the New note button and
 * the list of notes.
 * Called by `NotesView` (NotesView.tsx); calls `useDragResize`,
 * `NotesListBody`.
 */
export function NotesList(props: NotesListProps) {
  const resize = useDragResize({
    min: MIN_WIDTH,
    max: () => Math.min(MAX_WIDTH, Math.round(window.innerWidth * 0.5)),
    defaultWidth: DEFAULT_WIDTH,
    initial: rememberedWidth,
    onCommit: (width) => {
      rememberedWidth = width;
    },
  });
  return (
    <div
      ref={resize.setPaneRef}
      className={`relative flex h-full min-h-0 shrink-0 flex-col border-r border-stroke ${props.listClass}`}
    >
      <NotesListToolbar
        query={props.query}
        onQuery={props.onQuery}
        creating={props.creating}
        onCreate={props.onCreate}
      />
      <NotesListBody {...props} />
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize notes list"
        className={`absolute inset-y-0 -right-px z-10 w-1.5 cursor-col-resize touch-none ${
          resize.dragging ? "bg-content/15" : "hover:bg-content/10"
        }`}
        onPointerDown={resize.onPointerDown}
        onDoubleClick={resize.onDoubleClick}
      />
    </div>
  );
}

/**
 * The filter box and the New note button (a spinner while one is created).
 * Called by `NotesList`; calls nothing.
 */
function NotesListToolbar({
  query,
  onQuery,
  creating,
  onCreate,
}: Pick<NotesListProps, "query" | "onQuery" | "creating" | "onCreate">) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-stroke px-2">
      <div className="relative flex h-7 min-w-0 flex-1 items-center">
        <Search className="pointer-events-none absolute left-2 size-3 shrink-0 opacity-50" />
        <input
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          placeholder="Filter notes"
          aria-label="Filter notes"
          spellCheck={false}
          autoComplete="off"
          className="h-7 w-full rounded-md bg-transparent pl-7 pr-2 text-[12px] text-content outline-none placeholder:text-content/40"
        />
      </div>
      <button
        type="button"
        title="New note"
        aria-label="New note"
        disabled={creating}
        onClick={onCreate}
        className="grid size-6 shrink-0 place-items-center rounded-md text-content/45 hover:bg-content/10 hover:text-content disabled:opacity-40"
      >
        {creating ? (
          <LoaderCircle
            className="size-3.5 animate-spin"
            strokeWidth={1.75}
          />
        ) : (
          <Plus className="size-3.5" strokeWidth={1.75} />
        )}
      </button>
    </div>
  );
}

/**
 * The scrolling list: the load error or spinner before any notes, "no notes"
 * text, or a card per visible note.
 * Called by `NotesList`; calls `NoteCard` and the project rail's mark loaders.
 */
function NotesListBody({
  query,
  error,
  loading,
  notes,
  visible,
  activeId,
  onSelect,
}: NotesListProps) {
  const listLock = useLockOverscroll<HTMLDivElement>();
  const logos = useTabGroupLogos();
  const [mascots] = useState(loadTabGroupMascots);
  const [colors] = useState(loadTabGroupColors);
  const [customColors] = useState(loadTabGroupCustomColors);
  return (
    <div
      ref={listLock}
      className="min-h-0 flex-1 overflow-y-auto overscroll-none"
    >
      {error && notes.length === 0 ? (
        <p className="px-3 py-2 text-[12px] text-content/50">{error}</p>
      ) : loading && notes.length === 0 ? (
        <div className="flex justify-center py-10 text-content/40">
          <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} />
        </div>
      ) : visible.length === 0 ? (
        <p className="px-3 py-2 text-[12px] text-content/50">
          {query.trim()
            ? "No matching notes"
            : "No notes yet. Save a turn from the transcript, or create one here."}
        </p>
      ) : (
        <ul className="flex flex-col gap-0.5 p-1.5">
          {visible.map((note) => (
            <li key={note.id}>
              <NoteCard
                note={note}
                active={activeId === note.id}
                logos={logos}
                mascots={mascots}
                colors={colors}
                customColors={customColors}
                onSelect={() => onSelect(note.id)}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
