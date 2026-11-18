// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from "react";
import type { LinkedWorkItem } from "../../features/sessions/model/session";
import { copyText } from "../../platform/tauri/clipboard";
import { nextUnseenFinishedSessions } from "../../features/sessions/model/sessionDone";
import {
  orderedSessionActionIds,
  pruneSessionSelection,
  toggleSessionSelection,
} from "../../features/sessions/model/sessionSelection";
import {
  compareSessionSummaries,
  filterSessionsByArchive,
  filterSessionsByQuery,
} from "../../features/sessions/data/sessionHistory";
import {
  addSessionToFolder,
  applySessionListDrop,
  buildSessionList,
  createFolderWithSessions,
  loadPinnedSessionsCollapsed,
  loadReminderSessionsCollapsed,
  loadSessionFolders,
  mergeFolderSessionSummaries,
  pruneSessionFolders,
  removeSessionFromFolder,
  saveReminderSessionsCollapsed,
  savePinnedSessionsCollapsed,
  saveSessionFolders,
  sessionListNavigationIds,
  setFolderCollapsed,
  subscribeSessionFolders,
  ungroupedSessions,
  type SessionFolder,
  type SessionListDropTarget,
} from "../../features/sessions/model/sessionFolders";
import { LIST_PAGE_SIZE, listWindowSize } from "../../shared/lib/listWindow";
import {
  filterSessionsByHarness,
  filterSessionsByStatus,
  filterSessionsByTime,
  harnessesInSessions,
  hasActiveSessionFilters,
  loadSessionSidebarFilters,
  saveSessionSidebarFilters,
  type SessionSidebarFilters,
} from "../../features/sessions/model/sessionFilters";
import { inWorktreeFocus, type WorktreeFocus } from "../../features/source-control/model/worktreeFocus";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import type { EngineLinkedSession } from "../../features/sessions/data/engineSessions";
import type { SessionReminder } from "../../features/sessions/model/sessionReminders";
import { pickSessionMenuItem, sessionMenuItems, type SessionMenuAbilities, type SessionMenuOps, type SessionMenuTarget } from "./sidebarSessionMenu";

/*
 * The session sidebar's state (`Sidebar.tsx`): the project's folders and the
 * Pinned and Reminders groups, which sessions are listed and in what order,
 * selection, the right-click menus, and paging through a long list. Folders
 * and group folds are kept per project (`sessionFolders.ts`), filters for
 * the whole app (`sessionFilters.ts`).
 */

type At = { x: number; y: number };
type SelectEvent = { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean };

/**
 * The project's session folders and its groups' folds, kept in step with the
 * stored copy and with the sessions that still exist. A session just made in
 * a folder is kept there until the listing catches up with it.
 */
export function useSessionFolders(
  cwd: string,
  known: { sessions: SessionSummary[]; openSessions: readonly SessionSummary[]; activeSessionId?: string; settled: boolean },
) {
  const [folders, setFolders] = useState<SessionFolder[]>(() => loadSessionFolders(cwd));
  const [pinnedCollapsed, setPinnedCollapsed] = useState(() => loadPinnedSessionsCollapsed(cwd));
  const [remindersCollapsed, setRemindersCollapsed] = useState(() => loadReminderSessionsCollapsed(cwd));
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const pendingSessionIds = useRef(new Set<string>());

  useEffect(() => {
    setFolders(loadSessionFolders(cwd));
    setPinnedCollapsed(loadPinnedSessionsCollapsed(cwd));
    setRemindersCollapsed(loadReminderSessionsCollapsed(cwd));
    setRenamingFolderId(null);
    pendingSessionIds.current.clear();
  }, [cwd]);

  useEffect(() => subscribeSessionFolders(cwd, () => setFolders(loadSessionFolders(cwd))), [cwd]);

  const { sessions, openSessions, activeSessionId, settled } = known;
  useEffect(() => {
    if (!settled) return;
    const ids = new Set(sessions.map((session) => session.id));
    for (const session of openSessions) ids.add(session.id);
    if (activeSessionId) ids.add(activeSessionId);
    for (const id of pendingSessionIds.current) {
      ids.add(id);
      if (sessions.some((session) => session.id === id) || openSessions.some((session) => session.id === id)) {
        pendingSessionIds.current.delete(id);
      }
    }
    setFolders((current) => {
      const next = pruneSessionFolders(current, ids);
      if (next === current) return current;
      saveSessionFolders(cwd, next);
      return next;
    });
  }, [activeSessionId, cwd, openSessions, settled, sessions]);

  const commit = (next: SessionFolder[]) => {
    setFolders(next);
    saveSessionFolders(cwd, next);
  };
  /** Apply `change` to the latest folders and keep the result, unless nothing changed. */
  const update = (change: (current: SessionFolder[]) => SessionFolder[]) =>
    setFolders((current) => {
      const next = change(current);
      if (next === current) return current;
      saveSessionFolders(cwd, next);
      return next;
    });
  const foldPinned = (collapsed: boolean) => {
    setPinnedCollapsed(collapsed);
    savePinnedSessionsCollapsed(cwd, collapsed);
  };
  const foldReminders = (collapsed: boolean) => {
    setRemindersCollapsed(collapsed);
    saveReminderSessionsCollapsed(cwd, collapsed);
  };
  /** A session `onNew` just made inside `folderId`, which opens to show it. */
  const addNewSession = (folderId: string, sessionId: string) => {
    pendingSessionIds.current.add(sessionId);
    update((current) => setFolderCollapsed(addSessionToFolder(current, folderId, sessionId), folderId, false));
  };
  const drop = (draggedId: string, target: SessionListDropTarget) => {
    const { folders: next, createdId } = applySessionListDrop(folders, draggedId, target);
    if (next === folders) return;
    commit(next);
    if (createdId) setRenamingFolderId(createdId);
  };

  return {
    folders,
    commit,
    update,
    pinnedCollapsed,
    remindersCollapsed,
    foldPinned,
    foldReminders,
    renamingFolderId,
    setRenamingFolderId,
    addNewSession,
    drop,
  };
}

export type SessionFolders = ReturnType<typeof useSessionFolders>;

/**
 * Sessions that finished while the owner was elsewhere: given by App.tsx, or
 * worked out here from the busy set changing between renders.
 */
export function useUnseenFinished(
  busySessionIds: Set<string>,
  activeSessionId: string | undefined,
  given: Set<string> | undefined,
): Set<string> {
  const busyIds = useRef(busySessionIds);
  const focused = useRef(activeSessionId);
  const unseen = useRef<Set<string>>(new Set());
  if (busyIds.current !== busySessionIds || focused.current !== activeSessionId) {
    unseen.current = nextUnseenFinishedSessions({
      previousBusyIds: busyIds.current,
      busyIds: busySessionIds,
      previousUnseenIds: unseen.current,
      focusedSessionId: activeSessionId,
    });
    busyIds.current = busySessionIds;
    focused.current = activeSessionId;
  }
  return given ?? unseen.current;
}

/** The filters and the search box, which narrow the list without changing what is kept. */
export function useSessionFilters(tab: string) {
  const [filters, setFilters] = useState(loadSessionSidebarFilters);
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState<At | null>(null);
  useEffect(() => {
    if (tab === "sessions") return;
    setMenu(null);
    setQuery("");
  }, [tab]);
  const change = (next: SessionSidebarFilters) => {
    setFilters(next);
    saveSessionSidebarFilters(next);
  };
  return { filters, change, query, setQuery, menu, setMenu };
}

export type SessionStateSets = {
  busy: Set<string>;
  approval: Set<string>;
  unseenFinished: Set<string>;
};

/** Every filter, in the order they narrow, then sorted newest first. */
function filterSessions(
  listed: SessionSummary[],
  filters: SessionSidebarFilters,
  query: string,
  now: number,
  states: SessionStateSets,
): SessionSummary[] {
  const byArchive = filterSessionsByArchive(listed, filters.showArchived);
  const byHarness = filterSessionsByHarness(byArchive, filters.hiddenHarnesses);
  const byTime = filterSessionsByTime(byHarness, filters.time, now);
  const byStatus = filterSessionsByStatus(byTime, filters.status, states.busy, states.approval, states.unseenFinished);
  return [...filterSessionsByQuery(byStatus, query)].sort(compareSessionSummaries);
}

/** The key that, when it changes, starts the list again from its first page at the top. */
export function sessionListKey(cwd: string, filters: SessionSidebarFilters, query: string): string {
  const { showArchived, time, hiddenHarnesses, status } = filters;
  return [cwd, showArchived, time, hiddenHarnesses.join(","), status.working, status.needsApproval, status.done, query].join("\0");
}

/**
 * What the list shows: the project's sessions with the open tabs, in the
 * focused worktree, filtered and searched, as groups, folders and a page of
 * the rest; and the order keyboard navigation walks.
 */
export function useSessionListModel(input: {
  sessions: SessionSummary[];
  openSessions: readonly SessionSummary[];
  folders: SessionFolders;
  focusedWorktree: WorktreeFocus | undefined;
  filters: ReturnType<typeof useSessionFilters>;
  reminders: readonly SessionReminder[];
  states: SessionStateSets;
  activeSessionId?: string;
  now: number;
  limit: number;
}) {
  const { folders, filters, reminders } = input;
  const listed = mergeFolderSessionSummaries(input.sessions, input.openSessions, folders.folders).filter(
    (session) => !session.orchestrationLeadId && inWorktreeFocus(session, input.focusedWorktree),
  );
  const visible = filterSessions(listed, filters.filters, filters.query, input.now, input.states);
  const searchNarrowed = Boolean(filters.query.trim());
  // Summaries for the whole project stay in `sessions` so filters still work.
  // Folders sit above the ungrouped list. Only a page of ungrouped cards
  // mounts; the sentinel below asks for the next page.
  const reminderIds = new Set(reminders.map((reminder) => reminder.sessionId));
  const reminderGroup = {
    sessionIds: [...reminders].sort((a, b) => a.dueAt - b.dueAt).map((reminder) => reminder.sessionId),
    collapsed: folders.remindersCollapsed,
  };
  const ungrouped = ungroupedSessions(visible, folders.folders).filter((session) => !reminderIds.has(session.id));
  const activeIndex = ungrouped.findIndex((session) => session.id === input.activeSessionId);
  const shownCount = listWindowSize(ungrouped.length, input.limit, activeIndex);
  const fullEntries = buildSessionList(visible, folders.folders, ungrouped, folders.pinnedCollapsed, reminderGroup);
  const entries = buildSessionList(visible, folders.folders, ungrouped.slice(0, shownCount), folders.pinnedCollapsed, reminderGroup);
  const navigationIds = sessionListNavigationIds(fullEntries, searchNarrowed);
  return {
    listed,
    visible,
    entries,
    navigationIds,
    /** The order of the cards on screen (this page), which a Shift range follows. */
    pageNavigationIds: sessionListNavigationIds(entries, searchNarrowed),
    reminderIds,
    searchNarrowed,
    filtersActive: hasActiveSessionFilters(filters.filters),
    hasMore: shownCount < ungrouped.length,
    shownCount,
    harnesses: harnessesInSessions(input.sessions),
    visibleFolderIds: entries.flatMap((entry) => (entry.kind === "folder" ? [entry.folder.id] : [])),
  };
}

export type SessionListModel = ReturnType<typeof useSessionListModel>;

/** A running session's link to memory, by session id, for its row. */
export function memorySessionsById(linkedSessions: readonly EngineLinkedSession[]): Map<string, readonly string[]> {
  const byId = new Map<string, readonly string[]>();
  for (const linked of linkedSessions) {
    const ids = linked.memoryLink?.sessions;
    if (ids?.length) byId.set(linked.id, ids);
  }
  return byId;
}

/**
 * Paging through a long list, a page of ungrouped cards at a time: how many
 * are shown, and the list's scroller. A new list (`sessionListKey`) starts
 * again from its first page, scrolled to the top.
 */
export function useSessionPaging(listKey: string) {
  const [limit, setLimit] = useState(LIST_PAGE_SIZE);
  const scrollRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    setLimit(LIST_PAGE_SIZE);
    const scroller = scrollRef.current;
    if (scroller) scroller.scrollTop = 0;
  }, [listKey]);
  const nextPage = () => setLimit((current) => current + LIST_PAGE_SIZE);
  return { limit, nextPage, scrollRef, loadMoreRef };
}

/** The next page is asked for when the sentinel under the list scrolls near. */
export function useLoadMore(paging: ReturnType<typeof useSessionPaging>, active: boolean, hasMore: boolean, shownCount: number) {
  const { scrollRef, loadMoreRef, nextPage } = paging;
  const next = useRef(nextPage);
  next.current = nextPage;
  useEffect(() => {
    if (!active || !hasMore) return;
    const sentinel = loadMoreRef.current;
    const root = scrollRef.current;
    if (!sentinel || !root) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        next.current();
      },
      { root, rootMargin: "240px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [active, hasMore, shownCount]);
}

/** The range from the anchor to `sessionId` in the list's current order, and the anchor to keep. */
function selectionRange(visibleIds: string[], anchor: string, sessionId: string) {
  const start = visibleIds.indexOf(anchor);
  const end = visibleIds.indexOf(sessionId);
  const range = start < 0 || end < 0 ? [sessionId] : visibleIds.slice(Math.min(start, end), Math.max(start, end) + 1);
  return { range, anchor: start < 0 ? sessionId : anchor };
}

/**
 * Picking sessions: a click opens one; Ctrl or Cmd toggles it in the
 * selection; Shift selects the range from the anchor (with Ctrl or Cmd, adds
 * it). Escape, or a press off the cards, drops the selection. A selection made
 * only for a right-click menu ends with that menu.
 */
export function useSessionSelection(input: {
  cwd: string;
  tab: string;
  navigationIds: string[];
  activeSessionId?: string;
  onOpen: (sessionId: string) => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const anchorRef = useRef<string | null>(null);
  const forMenuRef = useRef(false);
  const navigationKey = input.navigationIds.join("\0");

  useEffect(() => {
    if (input.tab !== "sessions") {
      anchorRef.current = null;
      setSelected(new Set());
      return;
    }
    const available = new Set(input.navigationIds);
    if (anchorRef.current && !available.has(anchorRef.current)) anchorRef.current = null;
    setSelected((current) => pruneSessionSelection(current, available));
  }, [input.cwd, input.tab, navigationKey]);

  const clear = () => {
    anchorRef.current = null;
    forMenuRef.current = false;
    setSelected(new Set());
  };

  const select = (sessionId: string, event: SelectEvent, visibleIds: string[]) => {
    forMenuRef.current = false;
    if (event.shiftKey) {
      if (anchorRef.current && !visibleIds.includes(anchorRef.current)) anchorRef.current = null;
      const { range, anchor } = selectionRange(visibleIds, anchorRef.current ?? input.activeSessionId ?? sessionId, sessionId);
      anchorRef.current = anchor;
      setSelected((current) => new Set(event.ctrlKey || event.metaKey ? [...current, ...range] : range));
      return;
    }
    anchorRef.current = sessionId;
    if (event.ctrlKey || event.metaKey) {
      const next = toggleSessionSelection(selected, sessionId);
      if (next.size === 0) anchorRef.current = null;
      setSelected(next);
      return;
    }
    setSelected(new Set());
    input.onOpen(sessionId);
  };

  /** Right-click on a card outside the selection selects it alone, for the menu only. */
  const selectForMenu = (sessionId: string) => {
    forMenuRef.current = !selected.has(sessionId);
    if (forMenuRef.current) setSelected(new Set([sessionId]));
  };
  /** The menu closed: a selection made only for it goes too. */
  const endMenuSelection = () => {
    if (!forMenuRef.current) return;
    forMenuRef.current = false;
    anchorRef.current = null;
    setSelected(new Set());
  };

  return { selected, select, selectForMenu, endMenuSelection, clear };
}

export type SessionSelection = ReturnType<typeof useSessionSelection>;

/** While sessions are selected, Escape or a press off the cards (and off any menu) drops them. */
export function useSelectionDismiss(count: number, onClear: () => void) {
  const clear = useRef(onClear);
  clear.current = onClear;
  useEffect(() => {
    if (count === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") clear.current();
    };
    // A pointer landing off the cards drops the selection; a menu acting on
    // it stays open, and the cards handle their own clicks.
    const onPointerDown = (event: PointerEvent) => {
      const el = event.target instanceof Element ? event.target : null;
      if (el?.closest("[data-session-card],[data-popover-side]")) return;
      clear.current();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [count]);
}

/** What the sidebar can do with the sessions a menu acts on (App.tsx's handlers). */
export type SessionMenuHandlers = {
  onCancelReminders?: (sessionIds: readonly string[]) => void;
  onSetReminders?: (sessionIds: readonly string[], dueAt: number) => void;
  onPinSession?: (sessionId: string, pinned: boolean) => void;
  onPinSessions?: (sessionIds: readonly string[], pinned: boolean) => void;
  onRenameSession?: (sessionId: string, title: string) => void;
  onSetSessionLinkedWorkItem?: (sessionId: string, item: LinkedWorkItem | undefined) => void;
  onArchiveSession?: (sessionId: string, archived: boolean) => void;
  onArchiveSessions?: (sessionIds: readonly string[], archived: boolean) => void;
  onDeleteSession?: (sessionId: string) => void;
  onDeleteSessions?: (sessionIds: readonly string[]) => void;
};

/** Act on several sessions at once when the sidebar can, else one by one. */
function bulk<A extends unknown[]>(
  ids: string[],
  many: ((ids: readonly string[], ...rest: A) => void) | undefined,
  one: ((id: string, ...rest: A) => void) | undefined,
  ...rest: A
): void {
  if (ids.length > 1 && many) {
    many(ids, ...rest);
    return;
  }
  for (const id of ids) one?.(id, ...rest);
}

/** What each session-menu pick does: App.tsx's handlers, the folders, and the sidebar's own rename and link. */
function sessionMenuOps(
  handlers: SessionMenuHandlers,
  folders: SessionFolders,
  local: { rename: (sessionId: string) => void; link: (session: SessionSummary | null) => void },
): SessionMenuOps {
  return {
    cancelReminders: (ids) => handlers.onCancelReminders?.(ids),
    setReminders: (ids, dueAt) => {
      folders.foldReminders(false);
      handlers.onSetReminders?.(ids, dueAt);
    },
    pin: (ids, pinned) => bulk(ids, handlers.onPinSessions, handlers.onPinSession, pinned),
    rename: local.rename,
    copy: (value) => {
      void copyText(value).catch((error) => {
        console.error("Failed to copy session ID:", error);
      });
    },
    link: local.link,
    newFolder: (ids) => {
      const { folders: next, id: createdId } = createFolderWithSessions(folders.folders, ids);
      if (!createdId) return;
      folders.commit(next);
      folders.setRenamingFolderId(createdId);
    },
    addToFolder: (folderId, ids) => {
      const next = ids.reduce((current, id) => addSessionToFolder(current, folderId, id), folders.folders);
      folders.commit(setFolderCollapsed(next, folderId, false));
    },
    removeFromFolders: (ids) => folders.commit(ids.reduce((current, id) => removeSessionFromFolder(current, id), folders.folders)),
    archive: (ids, archived) => bulk(ids, handlers.onArchiveSessions, handlers.onArchiveSession, archived),
    delete: (ids) => bulk(ids, handlers.onDeleteSessions, handlers.onDeleteSession),
  };
}

function abilities(h: SessionMenuHandlers): SessionMenuAbilities {
  return {
    cancelReminders: Boolean(h.onCancelReminders),
    setReminders: Boolean(h.onSetReminders),
    pin: Boolean(h.onPinSession || h.onPinSessions),
    rename: Boolean(h.onRenameSession),
    link: Boolean(h.onSetSessionLinkedWorkItem),
    archive: Boolean(h.onArchiveSession || h.onArchiveSessions),
    delete: Boolean(h.onDeleteSession || h.onDeleteSessions),
  };
}

/**
 * The session and folder right-click menus. Only one of them, or the filters
 * menu, is open at a time, and scrolling the list closes them.
 */
export function useSidebarMenus(input: {
  selection: SessionSelection;
  folders: SessionFolders;
  filters: ReturnType<typeof useSessionFilters>;
  list: SessionListModel;
  reminders: readonly SessionReminder[];
  handlers: SessionMenuHandlers;
  scrollRef: RefObject<HTMLDivElement | null>;
  cwd: string;
}) {
  const { selection, folders, filters, list, handlers } = input;
  const [sessionMenu, setSessionMenu] = useState<(At & { sessionId: string }) | null>(null);
  const [folderMenu, setFolderMenu] = useState<(At & { folderId: string }) | null>(null);
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [linkingSession, setLinkingSession] = useState<SessionSummary | null>(null);

  useEffect(() => setFolderMenu(null), [input.cwd]);

  const closeSessionMenu = () => {
    setSessionMenu(null);
    selection.endMenuSelection();
  };

  useEffect(() => {
    if (!sessionMenu && !folderMenu && !filters.menu) return;
    const onScroll = () => {
      closeSessionMenu();
      setFolderMenu(null);
      filters.setMenu(null);
    };
    const scrollParent = input.scrollRef.current ?? window;
    scrollParent.addEventListener("scroll", onScroll, true);
    return () => scrollParent.removeEventListener("scroll", onScroll, true);
  }, [sessionMenu, folderMenu, filters.menu]);

  const target: SessionMenuTarget | null = sessionMenu ? menuTarget(sessionMenu.sessionId, selection, list, folders.folders, input.reminders) : null;
  const ops = sessionMenuOps(handlers, folders, { rename: setRenamingSessionId, link: setLinkingSession });

  const openSessionMenu = (sessionId: string, e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    selection.selectForMenu(sessionId);
    filters.setMenu(null);
    setFolderMenu(null);
    setSessionMenu({ x: e.clientX, y: e.clientY, sessionId });
  };
  const openFolderMenu = (folderId: string, e: ReactMouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    filters.setMenu(null);
    setSessionMenu(null);
    setFolderMenu({ x: e.clientX, y: e.clientY, folderId });
  };
  const toggleFilterMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (filters.menu) {
      filters.setMenu(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    setSessionMenu(null);
    setFolderMenu(null);
    filters.setMenu({ x: rect.right - 228, y: rect.bottom + 2 });
  };

  return {
    sessionMenu: sessionMenu && target
      ? {
          at: sessionMenu,
          count: target.ids.length,
          items: sessionMenuItems(target, abilities(handlers)),
          pick: (id: string) => {
            closeSessionMenu();
            pickSessionMenuItem(id, target, ops);
          },
          close: closeSessionMenu,
        }
      : null,
    /** Hide the session menu, keeping the selection (a card was picked, or the selection was dropped). */
    hideSessionMenu: () => setSessionMenu(null),
    folderMenu,
    setFolderMenu,
    openSessionMenu,
    openFolderMenu,
    toggleFilterMenu,
    closeSessionMenu,
    renamingSessionId,
    setRenamingSessionId,
    linkingSession,
    setLinkingSession,
  };
}

function menuTarget(
  sessionId: string,
  selection: SessionSelection,
  list: SessionListModel,
  folders: SessionFolder[],
  reminders: readonly SessionReminder[],
): SessionMenuTarget {
  const ids = orderedSessionActionIds(sessionId, selection.selected, list.navigationIds);
  return {
    sessionId,
    ids,
    sessions: ids.flatMap((id) => {
      const session = list.listed.find((entry) => entry.id === id);
      return session ? [session] : [];
    }),
    folders,
    reminderTimes: [...new Set(reminders.filter((reminder) => ids.includes(reminder.sessionId)).map((reminder) => reminder.dueAt))],
  };
}
