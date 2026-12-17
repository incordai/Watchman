// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { File } from "../../../shared/ui/icons";
import { useEffect, useMemo, useState } from "react";
import { OverlayNav } from "../../../app/shell/TitleBar";
import { WindowControls } from "../../../app/shell/WindowControls";
import { usePhoneSplit } from "../../../app/mobile/phoneSplit";
import { requestAddNoteToChat, type Note } from "../notes";
import { EXPLAINER_PAGE_TEMPLATE } from "../model/explainerPage";
import { importDocumentFile } from "../model/docImport";
import { loadChatState } from "../../chat/model/chatStore";
import { IS_MAC } from "../../../platform/tauri/platform";
import type { RecentProject } from "../../projects/model/recents";
import { filterNotes } from "./notesListModel";
import { useEscapeToClose, useNotes } from "./useNotes";
import { NotesList } from "./NotesList";
import { NoteDetail } from "./NoteEditor";

type Props = {
  besideRail?: boolean;
  compactRail?: boolean;
  cwd?: string;
  /** Notes was opened from the Chat tab (App.tsx, `usePageNavigation` notesFromChat), not over a project. */
  fromChat?: boolean;
  recents: RecentProject[];
  onClose: () => void;
  onToggleSidebar?: () => void;
};

/**
 * The Notes page: its title bar, the notes list and the open note's editor.
 * Escape closes it.
 * Called by the app shell (App.tsx); calls `useNotes`, `useEscapeToClose`,
 * `usePhoneSplit`, `NotesTitleBar`, `NotesList`, `NoteDetail`.
 */
export function NotesView({
  besideRail = false,
  compactRail = false,
  cwd,
  fromChat = false,
  recents,
  onClose,
  onToggleSidebar,
}: Props) {
  const notesState = useNotes();
  const { notes, selectedId, setSelectedId } = notesState;
  const [query, setQuery] = useState("");
  // A phone shows the note; the list slides in over it (`app/mobile/phoneSplit.tsx`),
  // out on arrival when no note is open.
  const split = usePhoneSplit(selectedId === null);
  useEscapeToClose(onClose);

  useEffect(() => {
    const onSelectNote = (event: Event) => {
      const id = (event as CustomEvent<{ id?: string }>).detail?.id;
      if (typeof id === "string" && id.trim()) {
        setSelectedId(id.trim());
        split.showDetail();
      }
    };
    window.addEventListener("watchman:select-note", onSelectNote);
    return () => window.removeEventListener("watchman:select-note", onSelectNote);
  }, [setSelectedId, split]);

  const visible = useMemo(() => filterNotes(notes, query), [notes, query]);

  const selected =
    visible.find((note) => note.id === selectedId) ??
    notes.find((note) => note.id === selectedId) ??
    null;

  // A note is kept where it is made: from the Chat tab, in its open group;
  // otherwise in the open project (`notePlace.ts`).
  const onCreate = () =>
    void notesState.create(fromChat ? { chatGroup: loadChatState().activeWorkspaceId } : { cwd }, () => {
      split.showDetail();
      setQuery("");
    });

  const onCreateExplainer = () =>
    void notesState.create(
      {
        ...(fromChat ? { chatGroup: loadChatState().activeWorkspaceId } : { cwd }),
        title: "System Explainer",
        body: EXPLAINER_PAGE_TEMPLATE,
        tags: ["explainer", "page"],
      },
      () => {
        split.showDetail();
        setQuery("");
      },
    );

  const onImportFile = async (file: File) => {
    const imported = await importDocumentFile(file);
    void notesState.create(
      {
        ...(fromChat ? { chatGroup: loadChatState().activeWorkspaceId } : { cwd }),
        title: imported.title,
        body: imported.markdown,
        tags: ["imported", imported.format],
      },
      () => {
        split.showDetail();
        setQuery("");
      },
    );
  };

  const onAddToChat = (note: Note) => {
    requestAddNoteToChat(note);
    onClose();
  };

  return (
    <div
      role="region"
      aria-label="Notes"
      data-app-notes
      className="flex min-h-0 min-w-0 flex-1 flex-col text-content"
    >
      <NotesTitleBar
        besideRail={besideRail}
        compactRail={compactRail}
        onClose={onClose}
        onToggleSidebar={onToggleSidebar}
      />
      <div className="flex min-h-0 min-w-0 flex-1">
        {split.scrim}
        <NotesList
          listClass={split.listClass}
          query={query}
          onQuery={setQuery}
          creating={notesState.creating}
          onCreate={onCreate}
          onCreateExplainer={onCreateExplainer}
          onImportFile={(f) => void onImportFile(f)}
          error={notesState.error}
          loading={notesState.loading}
          notes={notes}
          visible={visible}
          activeId={selected?.id}
          onSelect={(id) => {
            setSelectedId(id);
            split.showDetail();
          }}
        />
        <NoteDetail
          note={selected}
          recents={recents}
          activeCwd={cwd}
          onSaved={notesState.onSaved}
          onDelete={notesState.onDelete}
          onAddToChat={onAddToChat}
        />
      </div>
    </div>
  );
}

/**
 * The Notes page's title bar: room for the macOS traffic lights, the back /
 * sidebar buttons when Notes is not beside the rail, the title, and the
 * window controls off macOS.
 * Called by `NotesView`; calls `OverlayNav`, `WindowControls`.
 */
function NotesTitleBar({
  besideRail,
  compactRail,
  onClose,
  onToggleSidebar,
}: {
  besideRail: boolean;
  compactRail: boolean;
  onClose: () => void;
  onToggleSidebar?: () => void;
}) {
  return (
    <div
      className="flex h-10 shrink-0 select-none items-center border-b border-stroke"
      data-tauri-drag-region="deep"
    >
      {IS_MAC && compactRail ? <div className="w-4 shrink-0" /> : null}
      {IS_MAC && !besideRail ? <div className="w-[78px] shrink-0" /> : null}
      {besideRail ? null : (
        <OverlayNav onBack={onClose} onToggleSidebar={onToggleSidebar} />
      )}
      <div className="flex min-w-0 flex-1 items-center gap-2 px-3 text-[13px]">
        <File
          className="size-3.5 shrink-0 text-content/45"
          strokeWidth={1.75}
        />
        <span className="min-w-0 truncate text-content">Pages & Notes</span>
      </div>
      {IS_MAC ? null : <WindowControls />}
    </div>
  );
}
