// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useWorktreeFocus } from "../../features/source-control/model/worktreeFocus";
import { sessionDisplayTitle, type LinkedWorkItem } from "../../features/sessions/model/session";
import type { PaneEdge } from "../../features/workspace/model/layout";
import {
  dissolveFolder,
  reorderSessionFolders,
  setFolderColor,
  setFolderCustomColor,
  type SessionListDropTarget,
} from "../../features/sessions/model/sessionFolders";
import { WorktreesSection } from "../../features/source-control/ui/WorktreesSection";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import { useLockOverscroll } from "../../shared/hooks/useLockOverscroll";
import { useSortable } from "../../shared/hooks/useSortable";
import { ExplorerMenu, type ExplorerMenuItem } from "../../features/files/ui/ExplorerMenu";
import { SessionFiltersMenu } from "../../features/sessions/ui/SessionFiltersMenu";
import { LinkSessionWorkItemDialog } from "../../features/sessions/ui/LinkSessionWorkItemDialog";
import { SessionCard, SessionRenameRow } from "./SidebarSessionCard";
import { FolderColorSwatches } from "./SidebarFolders";
import { SessionsList, SessionsToolbar, type SessionEntryContext } from "./SidebarSessionList";
import {
  memorySessionsById,
  sessionListKey,
  useLoadMore,
  useSelectionDismiss,
  useSessionFilters,
  useSessionFolders,
  useSessionListModel,
  useSessionPaging,
  useSessionSelection,
  useSidebarMenus,
  useUnseenFinished,
  type SessionMenuHandlers,
} from "./useSidebarSessions";
import { hasProject, type SidebarProps, type SidebarTab } from "./sidebarProps";

/*
 * The session sidebar's Sessions tab (`Sidebar.tsx`): its state, which
 * `Sidebar` keeps while the panel is hidden (`useSessionsTab`), the tab itself
 * (`SessionsTab`), and the menus and dialog it opens (`SidebarMenus`).
 */

type Props = SidebarProps;
type SelectEvent = { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean };

const EMPTY_SET: ReadonlySet<string> = new Set();

const FOLDER_MENU_ITEMS: ExplorerMenuItem[] = [
  { kind: "item", id: "rename", label: "Rename", shortcut: "F2" },
  { kind: "sep" },
  { kind: "item", id: "ungroup", label: "Ungroup" },
];

/** The clock the cards' ages read, ticking every half minute while Sessions is shown. */
function useListClock(tab: SidebarTab): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (tab !== "sessions") return;
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [tab]);
  return now;
}

/**
 * The Sessions tab's state: folders, filters, the list and its pages,
 * selection and menus, and the list's order handed to App.tsx for keyboard
 * navigation. Kept by `Sidebar` whether or not the panel is shown.
 */
export function useSessionsTab(p: Props) {
  const now = useListClock(p.tab);
  const states = {
    busy: p.busySessionIds,
    approval: p.approvalSessionIds,
    unseenFinished: useUnseenFinished(p.busySessionIds, p.activeSessionId, p.unseenFinishedIds),
  };
  const openSessions = p.openSessions ?? [];
  const reminders = p.reminders ?? [];
  const folders = useSessionFolders(p.cwd, {
    sessions: p.sessions,
    openSessions,
    activeSessionId: p.activeSessionId,
    settled: !p.pending && p.status !== "error",
  });
  const filters = useSessionFilters(p.tab);
  const paging = useSessionPaging(sessionListKey(p.cwd, filters.filters, filters.query));
  const focusedWorktree = useWorktreeFocus(p.cwd);
  const list = useSessionListModel({
    sessions: p.sessions,
    openSessions,
    folders,
    focusedWorktree,
    filters,
    reminders,
    states,
    activeSessionId: p.activeSessionId,
    now,
    limit: paging.limit,
  });
  useLoadMore(paging, p.tab === "sessions", list.hasMore, list.shownCount);

  const { onSessionNavigationOrder } = p;
  const navigationKey = list.navigationIds.join("\0");
  useEffect(() => {
    onSessionNavigationOrder?.(list.navigationIds);
  }, [onSessionNavigationOrder, navigationKey]);

  const selection = useSessionSelection({
    cwd: p.cwd,
    tab: p.tab,
    navigationIds: list.navigationIds,
    activeSessionId: p.activeSessionId,
    onOpen: (sessionId) => {
      p.onSelectSession(sessionId);
      // On a phone the drawer slides away once a session is picked, as it does
      // for a file or a change: picking one already in the open tab changes no
      // tab, so App's tab-change close never fired and the drawer stayed over it.
      if (p.phone) p.onDismissPhoneDrawer?.();
    },
  });
  const menus = useSidebarMenus({
    selection,
    folders,
    filters,
    list,
    reminders,
    handlers: p satisfies SessionMenuHandlers,
    scrollRef: paging.scrollRef,
    cwd: p.cwd,
  });
  useSelectionDismiss(selection.selected.size, () => {
    selection.clear();
    menus.hideSessionMenu();
  });
  return { now, states, folders, filters, list, paging, selection, menus };
}

export type SessionsState = ReturnType<typeof useSessionsTab>;

/** The session, folder and filter menus, and the dialog that links GitHub work. */
export function SidebarMenus({ p, s }: { p: Props; s: SessionsState }) {
  const { menus, folders, filters, list } = s;
  const folderMenu = menus.folderMenu;
  const menuFolder = folderMenu ? folders.folders.find((folder) => folder.id === folderMenu.folderId) : undefined;
  const linking = menus.linkingSession;
  return (
    <>
      {menus.sessionMenu ? (
        <ExplorerMenu
          x={menus.sessionMenu.at.x}
          y={menus.sessionMenu.at.y}
          items={menus.sessionMenu.items}
          ariaLabel={menus.sessionMenu.count > 1 ? `${menus.sessionMenu.count} selected session actions` : "Session actions"}
          onPick={menus.sessionMenu.pick}
          onClose={menus.sessionMenu.close}
        />
      ) : null}
      {folderMenu ? (
        <ExplorerMenu
          x={folderMenu.x}
          y={folderMenu.y}
          items={FOLDER_MENU_ITEMS}
          ariaLabel="Folder actions"
          width={260}
          header={
            <FolderColorSwatches
              colorIndex={menuFolder?.colorIndex}
              customColor={menuFolder?.customColor}
              onChange={(colorIndex) => folders.commit(setFolderColor(folders.folders, folderMenu.folderId, colorIndex))}
              onCustomChange={(color) => folders.commit(setFolderCustomColor(folders.folders, folderMenu.folderId, color))}
            />
          }
          onPick={(id) => {
            menus.setFolderMenu(null);
            if (id === "rename") folders.setRenamingFolderId(folderMenu.folderId);
            else if (id === "ungroup") folders.commit(dissolveFolder(folders.folders, folderMenu.folderId));
          }}
          onClose={() => menus.setFolderMenu(null)}
        />
      ) : null}
      {filters.menu ? (
        <SessionFiltersMenu
          x={filters.menu.x}
          y={filters.menu.y}
          harnesses={list.harnesses}
          filters={filters.filters}
          onChange={filters.change}
          onClose={() => filters.setMenu(null)}
        />
      ) : null}
      {linking ? (
        <LinkSessionWorkItemDialog
          initial={linking.linkedWorkItem}
          sessionTitle={sessionDisplayTitle(linking.title, linking.harness)}
          onSave={(item) => {
            p.onSetSessionLinkedWorkItem?.(linking.id, item);
            menus.setLinkingSession(null);
          }}
          onClose={() => menus.setLinkingSession(null)}
        />
      ) : null}
    </>
  );
}

/** The session list's drop hint, cleared when the project changes. */
function useSessionDrop(cwd: string) {
  const [drop, setDrop] = useState<SessionListDropTarget | null>(null);
  useEffect(() => setDrop(null), [cwd]);
  return { drop, setDrop, is: (kind: SessionListDropTarget["kind"], id: string) => drop?.kind === kind && drop.id === id };
}

/**
 * A card's handlers. Cards are memoized: their handlers go through one stable
 * set that calls the latest version, so a sidebar render no longer re-renders
 * every card.
 */
function useCardActions(p: Props, s: SessionsState) {
  const latest = useRef({ p, s });
  latest.current = { p, s };
  return useMemo(
    () => ({
      select: (sessionId: string, event: SelectEvent) => {
        const { s } = latest.current;
        s.menus.hideSessionMenu();
        s.selection.select(sessionId, event, s.list.pageNavigationIds);
      },
      openWorkItem: (item: LinkedWorkItem, sessionId: string) => latest.current.p.onOpenInboxItem?.(item, sessionId),
      prefetch: (sessionId: string) => latest.current.p.onPrefetchSession?.(sessionId),
      placeOnPane: (sessionId: string, targetId: string, edge: PaneEdge) =>
        latest.current.p.onPlaceSessionOnPane?.(sessionId, targetId, edge),
      listDrop: (draggedId: string, target: SessionListDropTarget) => latest.current.s.folders.drop(draggedId, target),
      contextMenu: (sessionId: string, e: ReactMouseEvent<HTMLDivElement>) => latest.current.s.menus.openSessionMenu(sessionId, e),
      archive: (sessionId: string, archived: boolean) => latest.current.p.onArchiveSession?.(sessionId, archived),
      rename: (sessionId: string) => latest.current.s.menus.setRenamingSessionId(sessionId),
      delete: (sessionId: string) => latest.current.p.onDeleteSession?.(sessionId),
      close: (sessionId: string) => latest.current.p.onCloseSession?.(sessionId),
      canClose: async (sessionId: string) => (await latest.current.p.canCloseSession?.(sessionId)) === true,
    }),
    [],
  );
}

/** A session as a card, or as its rename row while it is renamed. */
function useCardRenderer(p: Props, s: SessionsState, drop: ReturnType<typeof useSessionDrop>) {
  const { menus, selection, states, list } = s;
  const actions = useCardActions(p, s);
  const memoryLinks = memorySessionsById(p.linkedSessions ?? []);
  const linkedUpdates = p.linkedSessionUpdateIds ?? EMPTY_SET;
  return (session: SessionSummary, compact = false) =>
    menus.renamingSessionId === session.id && p.onRenameSession ? (
      <SessionRenameRow
        session={session}
        isActive={session.id === p.activeSessionId}
        needsApproval={states.approval.has(session.id)}
        onCommit={(title) => {
          p.onRenameSession?.(session.id, title);
          menus.setRenamingSessionId(null);
        }}
        onCancel={() => menus.setRenamingSessionId(null)}
      />
    ) : (
      <SessionCard
        session={session}
        isActive={session.id === p.activeSessionId}
        isSelected={selection.selected.has(session.id)}
        busy={states.busy.has(session.id)}
        done={states.unseenFinished.has(session.id)}
        linkedUpdate={linkedUpdates.has(session.id)}
        memorySessions={memoryLinks.get(session.id)}
        needsApproval={states.approval.has(session.id)}
        dropTarget={drop.is("session", session.id)}
        compact={compact}
        now={s.now}
        onSelect={actions.select}
        onOpenWorkItem={p.onOpenInboxItem ? actions.openWorkItem : undefined}
        onPrefetch={p.onPrefetchSession ? actions.prefetch : undefined}
        onPlaceOnPane={p.onPlaceSessionOnPane ? actions.placeOnPane : undefined}
        onListDrop={list.reminderIds.has(session.id) ? undefined : actions.listDrop}
        onListDropTargetChange={drop.setDrop}
        onContextMenu={actions.contextMenu}
        onArchive={p.onArchiveSession ? actions.archive : undefined}
        onRename={p.onRenameSession ? actions.rename : undefined}
        onDelete={p.onDeleteSession ? actions.delete : undefined}
        onClose={p.onCloseSession ? actions.close : undefined}
        canClose={p.canCloseSession ? actions.canClose : undefined}
        closeStage={p.closeStages?.get(session.id)}
      />
    );
}

/** A new session started inside a folder, which the search stops hiding. */
function newInFolder(p: Props, s: SessionsState): SessionEntryContext["onNewInFolder"] {
  if (!p.onNew) return undefined;
  return (folderId) => {
    const sessionId = p.onNew?.();
    if (!sessionId) return;
    s.filters.setQuery("");
    s.folders.addNewSession(folderId, sessionId);
  };
}

/** Above the list while Sessions is shown: search and filters, then the agents' worktrees. */
function SessionsTabHeader({ p, s, gitRoot }: { p: Props; s: SessionsState; gitRoot: string }) {
  if (p.tab !== "sessions") return null;
  return (
    <>
      {hasProject(p.cwd) ? (
        <SessionsToolbar
          query={s.filters.query}
          onQuery={s.filters.setQuery}
          filtersActive={s.list.filtersActive}
          filtersOpen={!!s.filters.menu}
          onToggleFilters={s.menus.toggleFilterMenu}
        />
      ) : null}
      {p.worktreeAgents && hasProject(gitRoot) ? (
        <WorktreesSection
          cwd={gitRoot}
          enabled={p.open}
          agents={p.worktreeAgents}
          activeSessionId={p.activeSessionId}
          onSelectAgent={p.onSelectAgent}
          actions={p.worktreeActions}
          className="border-b border-stroke pt-1"
        />
      ) : null}
    </>
  );
}

/** The Sessions tab: search and filters, the agents' worktrees, then the list. */
export function SessionsTab({ p, s, gitRoot }: { p: Props; s: SessionsState; gitRoot: string }) {
  const { list, folders } = s;
  const sessionsLock = useLockOverscroll<HTMLDivElement>();
  const drop = useSessionDrop(p.cwd);
  const renderCard = useCardRenderer(p, s, drop);
  const folderSortable = useSortable(
    list.visibleFolderIds,
    (ids) => folders.update((current) => reorderSessionFolders(current, ids)),
    { axis: "y" },
  );
  const ctx: SessionEntryContext = {
    list,
    folders,
    states: { busy: s.states.busy, done: s.states.unseenFinished, approval: s.states.approval },
    folderSortable,
    isDropTarget: drop.is,
    renderCard,
    onFolderContextMenu: s.menus.openFolderMenu,
    onNewInFolder: newInFolder(p, s),
  };

  return (
    <>
      <SessionsTabHeader p={p} s={s} gitRoot={gitRoot} />
      <div
        ref={(el) => {
          sessionsLock(el);
          s.paging.scrollRef.current = el;
        }}
        className={`min-h-0 flex-1 overflow-y-auto overscroll-none ${p.tab === "sessions" ? "" : "hidden"}`}
      >
        {hasProject(p.cwd) ? (
          <SessionsList
            ctx={ctx}
            // Revisits render straight from cache, so this is only ever true
            // the first time a project is opened.
            pendingFirstLoad={p.pending && p.sessions.length === 0}
            failed={p.status === "error" && p.sessions.length === 0}
            narrowedByUser={list.searchNarrowed || list.filtersActive}
            loadMoreRef={s.paging.loadMoreRef}
          />
        ) : (
          <p className="px-3 py-2 text-[12px] text-content/50">No project folder</p>
        )}
      </div>
    </>
  );
}
