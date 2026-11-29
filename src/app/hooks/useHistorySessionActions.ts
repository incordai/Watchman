// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { message } from "@tauri-apps/plugin-dialog";
import {
  sessionDisplayTitle,
  sessionNeedsInput,
  type LinkedWorkItem,
  type Session,
} from "../../features/sessions/model/session";
import {
  readOlderBlocks,
  readSession,
  setSessionArchived,
  setSessionLinkedWorkItem,
  setSessionPinned,
  shouldPersistSession,
  upsertSession,
  type SessionSummary,
} from "../../features/sessions/data/sessionStore";
import { rememberLoadedSession } from "../../features/sessions/data/sessionCache";
import { sessionSavedState } from "../../features/sessions/data/savedState";
import { clearError, reasonText, reportError } from "../../features/notifications/model/errorNotices";
import { isWebClient } from "../../platform/web/mode";
import {
  mergeHistorySummary,
  mergeProjectHistorySummary,
  summaryFromSession,
} from "../../features/sessions/data/sessionHistory";
import { createSessionRemover } from "../../features/sessions/model/sessionRemoval";
import { archiveFocusedSession } from "../../features/sessions/model/archiveShortcut";
import type { SessionDeleteChoice } from "../../features/sessions/ui/DeleteSessionDialog";
import { releaseOrchestrationWorker } from "../../features/orchestration/model/orchestrationWorkspace";
import {
  closeSession,
  isCold,
  removalCounts,
  type CloseConfirmation,
  type CloseStage,
  type Inspection,
} from "../../features/sessions/model/closeSession";
import {
  listWorktrees,
  mergeWorktree,
  reviewWorktreeMerge,
  worktreeSessionIds,
} from "../../features/source-control/model/worktrees";
import {
  isFilesystemTab,
  leafIds,
  type WorkspaceTab,
} from "../../features/workspace/model/layout";
import { confirmCloseTerminals } from "../../features/terminal/model/terminalClose";
import { pathKey } from "../../shared/lib/paths";
import { confirmDiscardUnsaved, filesInWorkspaceTabs } from "../workspaceSessionModel";

/*
 * SAVED-SESSION ACTIONS (`App.tsx` Workspace): archiving, unarchiving,
 * deleting (offering to delete a worktree only that session used) and
 * pinning conversations from the sidebar, a title tab or the archive key,
 * and linking one to a work item (rolled back if the store refuses).
 * Removal goes through `sessionRemoval.ts` createSessionRemover, which
 * closes the session's tabs and stops its agent first.
 */

/** A linked work item's panel beside its session (`InboxView` LinkedWorkItemPanel). */
export type LinkedWorkItemPanelState = {
  item: LinkedWorkItem;
  sessionId: string;
  cwd: string;
};

type SessionDeleteDialogState = {
  title: string;
  /** The right-click Delete's offer to delete a worktree only this session used. */
  unusedWorktree?: string;
  /** The X's popup: what the owner is told before the chat is closed. */
  close?: CloseConfirmation;
  resolve: (choice: SessionDeleteChoice) => void;
};

type Flag = { readonly current: boolean };

const closeNoticeKey = (sessionId: string) => `session:close:${sessionId}`;

/**
 * The chat with every block: one loaded in part (a phone holds the newest
 * pages) is completed from the store, because the save and the popup's counts
 * must see all of it. Null when the rest cannot be read.
 */
async function withAllBlocks(session: Session): Promise<Session | null> {
  let blocks = session.blocks;
  let older = session.olderBlocks ?? 0;
  for (let page = 0; older > 0 && page < 500; page += 1) {
    const got = await readOlderBlocks(session.id, older).catch(() => null);
    if (!got?.blocks.length) return null;
    blocks = [...got.blocks, ...blocks];
    older = got.olderBlocks;
  }
  if (older > 0) return null;
  return blocks === session.blocks ? session : { ...session, blocks, olderBlocks: undefined };
}

export type HistorySessionActionsInput = {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  history: SessionSummary[];
  setHistory: Dispatch<SetStateAction<SessionSummary[]>>;
  setStoredLinkedSessions: Dispatch<SetStateAction<SessionSummary[]>>;
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  setTabs: Dispatch<SetStateAction<WorkspaceTab[]>>;
  activeTabIdRef: MutableRefObject<string>;
  activateTab: (id: string, paneId?: string, reason?: "session" | "workspace") => void;
  setComposerFocused: Dispatch<SetStateAction<boolean>>;
  dirtyFilesRef: MutableRefObject<Set<string>>;
  setDirtyFiles: Dispatch<SetStateAction<Set<string>>>;
  removingSessionIds: MutableRefObject<Set<string>>;
  switchingWorktrees: MutableRefObject<Map<string, string>>;
  deleteConfirmationPending: MutableRefObject<boolean>;
  setSessionDeleteDialog: Dispatch<SetStateAction<SessionDeleteDialogState | undefined>>;
  pendingPersist: MutableRefObject<Map<string, Session>>;
  lastPersisted: MutableRefObject<Map<string, string>>;
  loadedSessionCache: MutableRefObject<Map<string, Session>>;
  sessionLoads: MutableRefObject<Map<string, Promise<Session | null>>>;
  invalidateLoadedSession: (sessionId: string) => void;
  stopSessionForRemoval: (sessionId: string) => Promise<Session | undefined>;
  onRemoveWorktree: (cwd: string, path: string, force: boolean, keepSessions?: boolean) => Promise<void>;
  /** The read-only preflight of a removal (`useWorktreeRemoval.ts`): open files, terminals, uncommitted work. */
  onCheckWorktreeRemoval: (cwd: string, path: string, force: boolean) => Promise<void>;
  refreshHistory: (cwd: string) => Promise<void>;
  tabCloseScope: "workspace";
  sidebarCwd: string;
  setLinkedWorkItemPanels: Dispatch<
    SetStateAction<ReadonlyMap<string, LinkedWorkItemPanelState>>
  >;
  projectTerminalFocusedRef: Flag;
  searchViewOpenRef: Flag;
  inboxViewOpenRef: Flag;
  notesViewOpenRef: Flag;
  automationsViewOpenRef: Flag;
  memoryViewOpenRef: Flag;
  networkViewOpenRef: Flag;
  chatViewOpenRef: Flag;
  designViewOpenRef?: Flag;
  spaceViewOpenRef: Flag;
  settingsOpenRef: Flag;
  filePickerOpenRef: Flag;
  whatsNewVersionRef: { readonly current: unknown };
};

type RemoverWorkspace = Parameters<typeof createSessionRemover>[0]["workspace"];
type WorkspaceChange = Parameters<RemoverWorkspace["apply"]>[0];

async function findUnusedWorktreePath(
  seed: Session | SessionSummary | undefined,
  sessions: Session[],
  sessionId: string,
): Promise<string | undefined> {
  if (!seed?.worktreeCwd) return undefined;
  try {
    const { worktrees } = await listWorktrees(seed.cwd);
    const tree = worktrees.find(
      (entry) => pathKey(entry.path) === pathKey(seed.worktreeCwd!),
    );
    if (
      tree &&
      !tree.isMain &&
      !tree.locked &&
      tree.branch &&
      worktreeSessionIds(tree, sessions).every((id) => id === sessionId)
    ) {
      return tree.path;
    }
  } catch {
    // A failed lookup must never offer filesystem cleanup.
  }
  return undefined;
}

async function promptDeleteWorktreeIfUnused(
  input: HistorySessionActionsInput,
  seed: Session | SessionSummary | undefined,
  sessionId: string,
  label: string,
): Promise<{ cancelled: boolean; deleteWorktreePath?: string }> {
  input.deleteConfirmationPending.current = true;
  const unusedWorktree = await findUnusedWorktreePath(
    seed,
    input.sessionsRef.current,
    sessionId,
  );
  if (!unusedWorktree) {
    input.deleteConfirmationPending.current = false;
    return { cancelled: false };
  }
  const choice = await new Promise<SessionDeleteChoice>((resolve) => {
    input.setSessionDeleteDialog({ title: label, unusedWorktree, resolve });
  });
  input.deleteConfirmationPending.current = false;
  if (!choice.confirmed) return { cancelled: true };
  return {
    cancelled: false,
    deleteWorktreePath: choice.deleteWorktree ? unusedWorktree : undefined,
  };
}

function applyOrchestrationReleased(
  input: HistorySessionActionsInput,
  leadId: string,
): void {
  const released = input.sessionsRef.current.map((session) =>
    releaseOrchestrationWorker(session, leadId),
  );
  input.sessionsRef.current = released;
  input.setSessions(released);
  for (const [id, cached] of input.loadedSessionCache.current) {
    if (releaseOrchestrationWorker(cached, leadId) !== cached) {
      input.invalidateLoadedSession(id);
    }
  }
  for (const id of input.sessionLoads.current.keys()) {
    input.invalidateLoadedSession(id);
  }
  for (const [id, pending] of input.pendingPersist.current) {
    input.pendingPersist.current.set(id, releaseOrchestrationWorker(pending, leadId));
  }
  const releaseSummary = (entry: SessionSummary) =>
    entry.orchestrationLeadId === leadId
      ? { ...entry, orchestrationLeadId: undefined }
      : entry;
  input.setHistory((current) => current.map(releaseSummary));
  input.setStoredLinkedSessions((current) => current.map(releaseSummary));
}

function applySessionRemovedChange(
  input: HistorySessionActionsInput,
  sessionId: string,
  summary: SessionSummary | undefined,
  change: Extract<WorkspaceChange, { type: "removed" }>,
): void {
  const { removal } = change;
  input.lastPersisted.current.delete(sessionId);
  input.pendingPersist.current.delete(sessionId);
  const closingFiles = filesInWorkspaceTabs(removal.closedTabs);
  input.setDirtyFiles((current) => {
    const next = new Set(current);
    for (const file of closingFiles) next.delete(file.id);
    return next;
  });
  input.sessionsRef.current = removal.sessions;
  input.tabsRef.current = removal.tabs;
  input.setSessions(removal.sessions);
  input.setTabs(removal.tabs);
  if (removal.activeTabId !== input.activeTabIdRef.current) {
    input.activateTab(removal.activeTabId);
  }
  const activeTab = removal.tabs.find((tab) => tab.id === removal.activeTabId);
  input.setComposerFocused(
    removal.sessions.some((session) => session.id === activeTab?.focusedId),
  );
  if (change.mode === "archive") {
    if (change.session && shouldPersistSession(change.session)) {
      rememberLoadedSession(input.loadedSessionCache.current, change.session);
    }
    const archived =
      change.savedSummary ??
      summary ??
      (change.session && summaryFromSession(change.session));
    if (archived) {
      input.setHistory((current) =>
        mergeHistorySummary(current, { ...archived, archived: true }),
      );
    }
  } else {
    input.setHistory((current) => current.filter((entry) => entry.id !== sessionId));
    void input.refreshHistory(input.sidebarCwd);
  }
}

function applyRemoverWorkspaceChange(
  input: HistorySessionActionsInput,
  sessionId: string,
  summary: SessionSummary | undefined,
  change: WorkspaceChange,
): void {
  if (change.type === "stopped") {
    const next = input.sessionsRef.current.map((session) =>
      session.id === sessionId ? change.session : session,
    );
    input.sessionsRef.current = next;
    input.setSessions(next);
    return;
  }
  if (change.type === "orchestrationReleased") {
    applyOrchestrationReleased(input, change.leadId);
    return;
  }
  applySessionRemovedChange(input, sessionId, summary, change);
}

async function confirmRemoveClosedTabs(
  dirtyFilesRef: MutableRefObject<Set<string>>,
  closedTabs: WorkspaceTab[],
  removalMode: "archive" | "delete",
): Promise<boolean> {
  const files = filesInWorkspaceTabs(closedTabs);
  const unsaved = files.some(
    (file) => isFilesystemTab(file) && dirtyFilesRef.current.has(file.id),
  );
  if (
    unsaved &&
    !(await confirmDiscardUnsaved(
      `${removalMode === "archive" ? "Archive" : "Delete"} this conversation with unsaved files?`,
    ))
  ) {
    return false;
  }
  const terminals = files.filter((file) => file.terminal);
  return terminals.length === 0 || (await confirmCloseTerminals(terminals));
}

async function executeRemoveHistorySession(
  input: HistorySessionActionsInput,
  sessionId: string,
  mode: "archive" | "delete",
  skipDeleteConfirm: boolean,
): Promise<boolean> {
  if (
    input.removingSessionIds.current.has(sessionId) ||
    input.switchingWorktrees.current.has(sessionId) ||
    input.deleteConfirmationPending.current
  ) {
    return false;
  }
  const open = input.sessionsRef.current.find((session) => session.id === sessionId);
  const summary = input.history.find((entry) => entry.id === sessionId);
  const seed = open ?? summary;
  const label = seed ? sessionDisplayTitle(seed.title, seed.harness) : "this session";
  input.removingSessionIds.current.add(sessionId);
  let deleteWorktreePath: string | undefined;
  if (mode === "delete" && !skipDeleteConfirm) {
    const decision = await promptDeleteWorktreeIfUnused(input, seed, sessionId, label);
    if (decision.cancelled) {
      input.removingSessionIds.current.delete(sessionId);
      return false;
    }
    deleteWorktreePath = decision.deleteWorktreePath;
  }
  input.invalidateLoadedSession(sessionId);
  input.pendingPersist.current.delete(sessionId);
  try {
    const remover = createSessionRemover({
      mode,
      scope: input.tabCloseScope,
      replacement: {
        harness: seed?.harness ?? "cursor",
        cwd: seed?.cwd ?? input.sidebarCwd,
        model: seed?.model,
        runtimeMode: seed?.runtimeMode,
        modelSettings: open?.modelSettings,
      },
      workspace: {
        snapshot: () => ({
          tabs: input.tabsRef.current,
          sessions: input.sessionsRef.current,
          activeTabId: input.activeTabIdRef.current,
          dirtyFiles: input.dirtyFilesRef.current,
        }),
        apply: (change) => applyRemoverWorkspaceChange(input, sessionId, summary, change),
      },
      confirm: (closedTabs, removalMode) =>
        confirmRemoveClosedTabs(input.dirtyFilesRef, closedTabs, removalMode),
      stop: input.stopSessionForRemoval,
    });
    const removed = await remover.remove(sessionId);
    if (removed && deleteWorktreePath && seed) {
      await input.onRemoveWorktree(seed.cwd, deleteWorktreePath, false).catch((error) => {
        void message(
          `The session was deleted. Its worktree was kept.\n\n${String(error)}\n\nYou can manage it in Settings → Worktrees.`,
          { title: "Watchman", kind: "warning" },
        );
      });
    }
    return removed;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    void message(`Could not ${mode} this conversation.\n\n${detail}`, {
      title: "Watchman",
      kind: "error",
    });
    return false;
  } finally {
    input.removingSessionIds.current.delete(sessionId);
  }
}

function isAnySurfaceOpen(input: HistorySessionActionsInput): boolean {
  return Boolean(
    input.searchViewOpenRef.current ||
      input.inboxViewOpenRef.current ||
      input.notesViewOpenRef.current ||
      input.automationsViewOpenRef.current ||
      input.memoryViewOpenRef.current ||
      input.networkViewOpenRef.current ||
      input.chatViewOpenRef.current ||
      Boolean(input.designViewOpenRef?.current) ||
      input.spaceViewOpenRef.current ||
      input.settingsOpenRef.current ||
      input.filePickerOpenRef.current ||
      input.whatsNewVersionRef.current,
  );
}

function writeLinkedWorkItemToState(
  input: HistorySessionActionsInput,
  sessionId: string,
  nextItem: LinkedWorkItem | undefined,
  matchExpected?: LinkedWorkItem | undefined,
  checkMatch = false,
): void {
  const matches = (currentItem: LinkedWorkItem | undefined) =>
    !checkMatch || currentItem === matchExpected;
  const nextSessions = input.sessionsRef.current.map((session) =>
    session.id === sessionId && matches(session.linkedWorkItem)
      ? { ...session, linkedWorkItem: nextItem }
      : session,
  );
  input.sessionsRef.current = nextSessions;
  input.setSessions(nextSessions);
  input.setHistory((current) =>
    current.map((session) =>
      session.id === sessionId && matches(session.linkedWorkItem)
        ? { ...session, linkedWorkItem: nextItem }
        : session,
    ),
  );
  input.setStoredLinkedSessions((current) =>
    nextItem
      ? current.map((session) =>
          session.id === sessionId ? { ...session, linkedWorkItem: nextItem } : session,
        )
      : current.filter((session) => session.id !== sessionId),
  );
}

function updateSessionLinkedWorkItem(
  input: HistorySessionActionsInput,
  sessionId: string,
  linkedWorkItem: LinkedWorkItem | undefined,
): void {
  const previousLinkedWorkItem =
    input.sessionsRef.current.find((session) => session.id === sessionId)?.linkedWorkItem ??
    input.history.find((session) => session.id === sessionId)?.linkedWorkItem;
  input.invalidateLoadedSession(sessionId);
  input.loadedSessionCache.current.delete(sessionId);
  writeLinkedWorkItemToState(input, sessionId, linkedWorkItem);
  input.setLinkedWorkItemPanels((current) => {
    if (!current.has(sessionId)) return current;
    const next = new Map(current);
    next.delete(sessionId);
    return next;
  });

  void setSessionLinkedWorkItem(sessionId, linkedWorkItem).catch((error) => {
    writeLinkedWorkItemToState(
      input,
      sessionId,
      previousLinkedWorkItem,
      linkedWorkItem,
      true,
    );
    void input.refreshHistory(input.sidebarCwd);
    void message(
      `Could not update this conversation's GitHub link.\n\n${String(error)}`,
      { title: "Watchman", kind: "error" },
    );
  });
}

async function inspectSessionForClose(
  input: HistorySessionActionsInput,
  sessionId: string,
): Promise<Inspection> {
  const open = input.sessionsRef.current.find((session) => session.id === sessionId);
  const summary = input.history.find((entry) => entry.id === sessionId);
  if (!open && !summary) {
    return { kind: "blocked", reason: "This chat is no longer in the list." };
  }
  if (
    input.removingSessionIds.current.has(sessionId) ||
    input.switchingWorktrees.current.has(sessionId)
  ) {
    return { kind: "blocked", reason: "This chat is being changed right now." };
  }
  const cold = isCold({
    busy: !!open?.busy || !!open?.pendingSwitch,
    needsApproval: !!open && sessionNeedsInput(open),
    queued: !!open?.queuedMessages?.length,
    updatedAt: summary?.updatedAt,
    now: Date.now(),
  });
  if (!cold) {
    return {
      kind: "blocked",
      reason:
        "This chat is not cold: it was active within the last hour, or something is running or waiting in it.",
    };
  }
  const full = open ?? (await readSession(sessionId).catch(() => null));
  if (!full) return { kind: "blocked", reason: "This chat could not be read." };
  if (isWebClient() && full.worktreeCwd && !full.worktreeRemoved) {
    return {
      kind: "blocked",
      reason: "A chat with a worktree is removed from the desktop app.",
    };
  }
  const whole = await withAllBlocks(full);
  if (!whole) return { kind: "blocked", reason: "The whole chat could not be loaded." };
  const saved = await sessionSavedState(whole);
  if (!saved.saved) return { kind: "blocked", reason: saved.reason };
  return {
    kind: "ready",
    saved,
    removal: removalCounts(whole),
    target: {
      cwd: whole.cwd,
      worktreeCwd: whole.worktreeCwd,
      worktreeRemoved: whole.worktreeRemoved,
    },
  };
}

async function executeCloseHistorySession(params: {
  input: HistorySessionActionsInput;
  closingSessions: MutableRefObject<Set<string>>;
  setCloseStages: Dispatch<SetStateAction<ReadonlyMap<string, CloseStage>>>;
  inspectForClose: (sessionId: string) => Promise<Inspection>;
  onRemoveHistorySession: (
    sessionId: string,
    mode: "archive" | "delete",
    skipDeleteConfirm?: boolean,
  ) => Promise<boolean>;
  sessionId: string;
}): Promise<boolean> {
  const { input, closingSessions, setCloseStages, inspectForClose, onRemoveHistorySession, sessionId } = params;
  if (
    closingSessions.current.has(sessionId) ||
    input.removingSessionIds.current.has(sessionId) ||
    input.switchingWorktrees.current.has(sessionId) ||
    input.deleteConfirmationPending.current
  ) {
    return false;
  }
  const open = input.sessionsRef.current.find((session) => session.id === sessionId);
  const seed = open ?? input.history.find((entry) => entry.id === sessionId);
  if (!seed) return false;
  const title = sessionDisplayTitle(seed.title, seed.harness);
  closingSessions.current.add(sessionId);
  try {
    const outcome = await closeSession(
      {
        id: sessionId,
        title,
        cwd: seed.cwd,
        worktreeCwd: seed.worktreeCwd,
        worktreeRemoved: seed.worktreeRemoved,
      },
      {
        openSessions: () => input.sessionsRef.current,
        confirm: (confirmation) => {
          input.deleteConfirmationPending.current = true;
          return new Promise<boolean>((resolve) => {
            input.setSessionDeleteDialog({
              title,
              close: confirmation,
              resolve: (choice) => {
                input.deleteConfirmationPending.current = false;
                resolve(choice.confirmed);
              },
            });
          });
        },
        inspect: inspectForClose,
        stage: (stage) => setCloseStages((current) => new Map(current).set(sessionId, stage)),
        worktrees: {
          list: listWorktrees,
          review: reviewWorktreeMerge,
          merge: mergeWorktree,
          checkRemoval: (project, path) => input.onCheckWorktreeRemoval(project, path, false),
          remove: (project, path) => input.onRemoveWorktree(project, path, false, true),
        },
        removeSession: (id) => onRemoveHistorySession(id, "delete", true),
      },
    );
    if (outcome.kind === "blocked") {
      reportError(closeNoticeKey(sessionId), "Could not remove this chat", {
        say: "This chat was not removed. Read why below, fix it, then try again.",
        details: outcome.reason,
      });
    } else {
      clearError(closeNoticeKey(sessionId));
    }
    return outcome.kind === "closed";
  } catch (error) {
    reportError(closeNoticeKey(sessionId), "Could not remove this chat", {
      say: "This chat was not removed. Try again in a moment.",
      details: reasonText(error),
    });
    return false;
  } finally {
    closingSessions.current.delete(sessionId);
    setCloseStages((current) => {
      if (!current.has(sessionId)) return current;
      const next = new Map(current);
      next.delete(sessionId);
      return next;
    });
  }
}

async function pinHistorySessionInStore(
  sessionsRef: MutableRefObject<Session[]>,
  setHistory: Dispatch<SetStateAction<SessionSummary[]>>,
  sessionId: string,
  pinned: boolean,
): Promise<void> {
  const open = sessionsRef.current.find((session) => session.id === sessionId);
  if (open && shouldPersistSession(open)) {
    await upsertSession(open).catch(() => undefined);
  }
  await setSessionPinned(sessionId, pinned).catch(() => undefined);
  setHistory((current) => {
    const existing = current.find((entry) => entry.id === sessionId);
    if (existing) return mergeProjectHistorySummary(current, { ...existing, pinned });
    if (!open) return current;
    return mergeProjectHistorySummary(current, { ...summaryFromSession(open), pinned });
  });
}

function useArchiveAndPinActions(
  input: HistorySessionActionsInput,
  onRemoveHistorySession: (
    sessionId: string,
    mode: "archive" | "delete",
    skipDeleteConfirm?: boolean,
  ) => Promise<boolean>,
) {
  const onArchiveHistorySession = useCallback(
    async (sessionId: string, archived: boolean) => {
      if (archived) return onRemoveHistorySession(sessionId, "archive");
      if (input.removingSessionIds.current.has(sessionId)) return false;
      try {
        await setSessionArchived(sessionId, false);
        input.setHistory((current) =>
          current.map((entry) =>
            entry.id === sessionId ? { ...entry, archived: false } : entry,
          ),
        );
        return true;
      } catch (error) {
        void message(`Could not unarchive this conversation.\n\n${String(error)}`, {
          title: "Watchman",
          kind: "error",
        });
        return false;
      }
    },
    [onRemoveHistorySession],
  );

  const onArchiveFocusedSession = useCallback(
    (event: KeyboardEvent) => {
      archiveFocusedSession(
        event,
        {
          activeTabId: input.activeTabIdRef.current,
          tabs: input.tabsRef.current,
          sessions: input.sessionsRef.current,
          projectTerminalFocused: input.projectTerminalFocusedRef.current,
          surfaceOpen: isAnySurfaceOpen(input),
        },
        (sessionId) => void onArchiveHistorySession(sessionId, true),
      );
    },
    [onArchiveHistorySession],
  );

  const onPinHistorySession = useCallback(
    (sessionId: string, pinned: boolean) =>
      pinHistorySessionInStore(input.sessionsRef, input.setHistory, sessionId, pinned),
    [],
  );

  const onArchiveHistorySessions = useCallback(
    async (sessionIds: readonly string[], archived: boolean) => {
      for (const sessionId of sessionIds) {
        if (!(await onArchiveHistorySession(sessionId, archived))) break;
      }
    },
    [onArchiveHistorySession],
  );

  const onPinHistorySessions = useCallback(
    async (sessionIds: readonly string[], pinned: boolean) => {
      await Promise.all(sessionIds.map((id) => onPinHistorySession(id, pinned)));
    },
    [onPinHistorySession],
  );

  return {
    onArchiveHistorySession,
    onArchiveFocusedSession,
    onPinHistorySession,
    onArchiveHistorySessions,
    onPinHistorySessions,
  };
}

function useDeleteAndTitleTabActions(
  input: HistorySessionActionsInput,
  onRemoveHistorySession: (
    sessionId: string,
    mode: "archive" | "delete",
    skipDeleteConfirm?: boolean,
  ) => Promise<boolean>,
  onArchiveHistorySessions: (sessionIds: readonly string[], archived: boolean) => Promise<void>,
) {
  const onDeleteWorktreeSessions = useCallback(
    async (sessionIds: readonly string[]): Promise<boolean> => {
      for (const sessionId of sessionIds) {
        if (!(await onRemoveHistorySession(sessionId, "delete", true))) return false;
      }
      return true;
    },
    [onRemoveHistorySession],
  );

  const onDeleteHistorySession = useCallback(
    (sessionId: string) => onRemoveHistorySession(sessionId, "delete"),
    [onRemoveHistorySession],
  );

  const onDeleteHistorySessions = useCallback(
    async (sessionIds: readonly string[]) => {
      if (sessionIds.length === 0) return;
      if (
        !window.confirm(
          `Delete ${sessionIds.length} selected conversations? This can’t be undone.`,
        )
      ) {
        return;
      }
      for (const sessionId of sessionIds) {
        if (!(await onRemoveHistorySession(sessionId, "delete", true))) break;
      }
    },
    [onRemoveHistorySession],
  );

  const sessionIdsInTitleTab = useCallback((tabId: string): string[] => {
    const tab = input.tabsRef.current.find((entry) => entry.id === tabId);
    if (!tab) return [];
    const openSessionIds = new Set(input.sessionsRef.current.map((s) => s.id));
    return leafIds(tab.layout).filter((id) => openSessionIds.has(id));
  }, []);

  const onArchiveTitleTab = useCallback(
    (tabId: string) => void onArchiveHistorySessions(sessionIdsInTitleTab(tabId), true),
    [onArchiveHistorySessions, sessionIdsInTitleTab],
  );

  const onDeleteTitleTab = useCallback(
    (tabId: string) => {
      const sessionIds = sessionIdsInTitleTab(tabId);
      if (sessionIds.length === 1) void onDeleteHistorySession(sessionIds[0]);
      else if (sessionIds.length > 1) void onDeleteHistorySessions(sessionIds);
    },
    [onDeleteHistorySession, onDeleteHistorySessions, sessionIdsInTitleTab],
  );

  return {
    onDeleteWorktreeSessions,
    onDeleteHistorySession,
    onDeleteHistorySessions,
    onArchiveTitleTab,
    onDeleteTitleTab,
  };
}

export function useHistorySessionActions(input: HistorySessionActionsInput) {
  const onRemoveHistorySession = useCallback(
    (sessionId: string, mode: "archive" | "delete", skipDeleteConfirm = false) =>
      executeRemoveHistorySession(input, sessionId, mode, skipDeleteConfirm),
    [
      input.activateTab,
      input.history,
      input.invalidateLoadedSession,
      input.refreshHistory,
      input.sidebarCwd,
      input.stopSessionForRemoval,
      input.tabCloseScope,
      input.onRemoveWorktree,
    ],
  );

  const archiveAndPin = useArchiveAndPinActions(input, onRemoveHistorySession);
  const deleteAndTabs = useDeleteAndTitleTabActions(
    input,
    onRemoveHistorySession,
    archiveAndPin.onArchiveHistorySessions,
  );

  const onSetHistorySessionLinkedWorkItem = useCallback(
    (sessionId: string, linkedWorkItem: LinkedWorkItem | undefined) =>
      updateSessionLinkedWorkItem(input, sessionId, linkedWorkItem),
    [input.history, input.invalidateLoadedSession, input.refreshHistory, input.sidebarCwd],
  );

  const closingSessions = useRef(new Set<string>());
  const [closeStages, setCloseStages] = useState<ReadonlyMap<string, CloseStage>>(
    () => new Map(),
  );
  const inspectForClose = useCallback(
    (sessionId: string) => inspectSessionForClose(input, sessionId),
    [input.history],
  );
  const canCloseHistorySession = useCallback(
    async (sessionId: string): Promise<boolean> =>
      (await inspectForClose(sessionId)).kind === "ready",
    [inspectForClose],
  );
  const onCloseHistorySession = useCallback(
    (sessionId: string) =>
      executeCloseHistorySession({
        input,
        closingSessions,
        setCloseStages,
        inspectForClose,
        onRemoveHistorySession,
        sessionId,
      }),
    [
      input.history,
      inspectForClose,
      input.onCheckWorktreeRemoval,
      onRemoveHistorySession,
      input.onRemoveWorktree,
    ],
  );

  return {
    ...archiveAndPin,
    onSetHistorySessionLinkedWorkItem,
    ...deleteAndTabs,
    onCloseHistorySession,
    canCloseHistorySession,
    closeStages,
  };
}
