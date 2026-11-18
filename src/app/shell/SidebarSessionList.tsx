// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ListFilter, Search } from "../../shared/ui/icons";
import type { MouseEvent as ReactMouseEvent, ReactNode, RefObject } from "react";
import { renameFolder, setFolderCollapsed, type SessionListDropTarget } from "../../features/sessions/model/sessionFolders";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import type { useSortable } from "../../shared/hooks/useSortable";
import { SessionsEmpty } from "../../features/sessions/ui/SessionsEmpty";
import { SessionFolderEntry, SessionGroupEntry, type SessionStates } from "./SidebarFolders";
import type { SessionFolders, SessionListModel } from "./useSidebarSessions";

/*
 * The Sessions tab of the session sidebar (`Sidebar.tsx`): the search box and
 * filters, then Pinned, Reminders, the owner's folders and a page of the rest,
 * or a line saying why there is nothing to show.
 */

function SessionsHeaderButton({
  label,
  active = false,
  open = false,
  hasPopup = false,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  open?: boolean;
  hasPopup?: boolean;
  onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-expanded={open}
      aria-haspopup={hasPopup ? "menu" : undefined}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={onClick}
      className={`relative z-50 grid size-6 place-items-center rounded-md text-content/50 hover:bg-content/10 hover:text-content ${
        open || active ? "bg-selection text-content" : ""
      }`}
    >
      {children}
    </button>
  );
}

/** Search the conversations and open the filters. Escape clears the search. */
export function SessionsToolbar({
  query,
  onQuery,
  filtersActive,
  filtersOpen,
  onToggleFilters,
}: {
  query: string;
  onQuery: (query: string) => void;
  filtersActive: boolean;
  filtersOpen: boolean;
  onToggleFilters: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-stroke px-2">
      <div className="relative flex h-7 min-w-0 flex-1 items-center">
        <Search className="pointer-events-none absolute left-2 size-3 shrink-0 opacity-50" />
        <input
          type="text"
          value={query}
          placeholder="Search conversations..."
          aria-label="Search conversations"
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            if (query) onQuery("");
          }}
          className="h-full w-full min-w-0 rounded-md bg-transparent py-0 pl-7 pr-2 text-[12px] text-content outline-none placeholder:text-content/35"
        />
      </div>
      <SessionsHeaderButton label="Filter sessions" active={filtersActive} open={filtersOpen} hasPopup onClick={onToggleFilters}>
        <ListFilter className="size-3" strokeWidth={1.75} />
      </SessionsHeaderButton>
    </div>
  );
}

const quietLine = (text: string) => <p className="px-3 py-2 text-[12px] text-content/50">{text}</p>;

/**
 * Why the list is empty, or null when it is not. A project's first load stays
 * deliberately blank: the listing is served from a covering index and resolves
 * within a frame or two, so a placeholder only ever flashed — reading as a
 * glitch rather than as progress. This is checked before the empty state so
 * that cannot claim "No sessions yet" before the rows have landed.
 */
function emptyState(input: {
  pendingFirstLoad: boolean;
  failed: boolean;
  visibleCount: number;
  narrowedByUser: boolean;
  searchNarrowed: boolean;
}): ReactNode | false {
  if (input.pendingFirstLoad) return null;
  if (input.failed) return quietLine("Couldn’t load sessions");
  if (input.visibleCount > 0) return false;
  // A narrowed-down result is a transient answer to what the user just typed,
  // so it stays a quiet line of text. Only the genuine "this project has
  // nothing in it" case earns the illustration.
  if (input.narrowedByUser) {
    return quietLine(input.searchNarrowed ? "No matching sessions" : "No sessions match these filters");
  }
  return <SessionsEmpty message="Sessions you start will show up here" />;
}

export type SessionEntryContext = {
  list: SessionListModel;
  folders: SessionFolders;
  states: SessionStates;
  folderSortable: ReturnType<typeof useSortable>;
  isDropTarget: (kind: SessionListDropTarget["kind"], id: string) => boolean;
  renderCard: (session: SessionSummary, compact?: boolean) => ReactNode;
  onFolderContextMenu: (folderId: string, event: ReactMouseEvent<HTMLButtonElement>) => void;
  /** Absent when the sidebar cannot start a session. */
  onNewInFolder?: (folderId: string) => void;
};

/** One entry of the list: a group, a folder, or an ungrouped card. */
function SessionEntry({ index, ctx }: { index: number; ctx: SessionEntryContext }) {
  const { list, folders } = ctx;
  const entry = list.entries[index];
  const beforeUngrouped = list.entries[index + 1]?.kind === "session";
  const compactCard = (session: SessionSummary) => ctx.renderCard(session, true);
  if (entry.kind === "pinned" || entry.kind === "reminders") {
    const reminders = entry.kind === "reminders";
    return (
      <SessionGroupEntry
        kind={entry.kind}
        sessions={entry.sessions}
        collapsed={entry.collapsed}
        beforeUngrouped={beforeUngrouped}
        searchNarrowed={list.searchNarrowed}
        states={ctx.states}
        renderCard={compactCard}
        onToggleCollapsed={reminders ? folders.foldReminders : folders.foldPinned}
      />
    );
  }
  if (entry.kind === "folder") {
    const { folder } = entry;
    return (
      <SessionFolderEntry
        folder={folder}
        sessions={entry.sessions}
        index={list.visibleFolderIds.indexOf(folder.id)}
        beforeUngrouped={beforeUngrouped}
        searchNarrowed={list.searchNarrowed}
        renaming={folders.renamingFolderId === folder.id}
        dropTarget={ctx.isDropTarget("folder", folder.id)}
        states={ctx.states}
        sortable={ctx.folderSortable}
        renderCard={compactCard}
        actions={{
          onRename: (name) => {
            folders.commit(renameFolder(folders.folders, folder.id, name));
            folders.setRenamingFolderId(null);
          },
          onCancelRename: () => folders.setRenamingFolderId(null),
          onStartRename: () => folders.setRenamingFolderId(folder.id),
          onToggleCollapsed: () => folders.commit(setFolderCollapsed(folders.folders, folder.id, !folder.collapsed)),
          onContextMenu: (event) => ctx.onFolderContextMenu(folder.id, event),
          onNewSession: ctx.onNewInFolder ? () => ctx.onNewInFolder?.(folder.id) : undefined,
        }}
      />
    );
  }
  return <li>{ctx.renderCard(entry.session)}</li>;
}

function entryKey(entry: SessionListModel["entries"][number]): string {
  if (entry.kind === "folder") return entry.folder.id;
  if (entry.kind === "session") return entry.session.id;
  return `${entry.kind}-sessions`;
}

/** The Sessions tab's list, or why it is empty. */
export function SessionsList({
  ctx,
  pendingFirstLoad,
  failed,
  narrowedByUser,
  loadMoreRef,
}: {
  ctx: SessionEntryContext;
  pendingFirstLoad: boolean;
  /** The listing failed and nothing is known for this project. */
  failed: boolean;
  narrowedByUser: boolean;
  loadMoreRef: RefObject<HTMLLIElement | null>;
}) {
  const { list } = ctx;
  const empty = emptyState({
    pendingFirstLoad,
    failed,
    visibleCount: list.visible.length,
    narrowedByUser,
    searchNarrowed: list.searchNarrowed,
  });
  if (empty !== false) return <div>{empty}</div>;
  return (
    <div>
      <ul className="flex flex-col gap-0.5 p-1.5">
        {list.entries.map((entry, index) => (
          <SessionEntry key={entryKey(entry)} index={index} ctx={ctx} />
        ))}
        {list.hasMore ? <li ref={loadMoreRef} aria-hidden className="h-px list-none" /> : null}
      </ul>
    </div>
  );
}
