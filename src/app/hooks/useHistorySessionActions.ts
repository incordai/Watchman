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

export function useHistorySessionActions(input: HistorySessionActionsInput) {
  const {
    sessionsRef,
    setSessions,
    history,
    setHistory,
    setStoredLinkedSessions,
    tabsRef,
    setTabs,
    activeTabIdRef,
    activateTab,
    setComposerFocused,
    dirtyFilesRef,
    setDirtyFiles,
    removingSessionIds,
    switchingWorktrees,
    deleteConfirmationPending,
    setSessionDeleteDialog,
    pendingPersist,
    lastPersisted,
    loadedSessionCache,
    sessionLoads,
    invalidateLoadedSession,
    stopSessionForRemoval,
    onRemoveWorktree,
    onCheckWorktreeRemoval,
    refreshHistory,
    tabCloseScope,
    sidebarCwd,
    setLinkedWorkItemPanels,
    projectTerminalFocusedRef,
    searchViewOpenRef,
    inboxViewOpenRef,
    notesViewOpenRef,
    automationsViewOpenRef,
    memoryViewOpenRef,
    networkViewOpenRef,
    chatViewOpenRef,
    designViewOpenRef,
    spaceViewOpenRef,
    settingsOpenRef,
    filePickerOpenRef,
    whatsNewVersionRef,
  } = input;

  const onRemoveHistorySession = useCallback(
    async (
      sessionId: string,
      mode: "archive" | "delete",
      skipDeleteConfirm = false,
    ): Promise<boolean> => {
      if (
        removingSessionIds.current.has(sessionId) ||
        switchingWorktrees.current.has(sessionId) ||
        deleteConfirmationPending.current
      )
        return false;
      const open = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      const summary = history.find((entry) => entry.id === sessionId);
      const seed = open ?? summary;
      const label = seed
        ? sessionDisplayTitle(seed.title, seed.harness)
        : "this session";
      removingSessionIds.current.add(sessionId);
      let deleteWorktreePath: string | undefined;
      if (mode === "delete" && !skipDeleteConfirm) {
        deleteConfirmationPending.current = true;
        let unusedWorktree: string | undefined;
        if (seed?.worktreeCwd) {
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
              worktreeSessionIds(tree, sessionsRef.current).every(
                (id) => id === sessionId,
              )
            )
              unusedWorktree = tree.path;
          } catch {
            // A failed lookup must never offer filesystem cleanup.
          }
        }
        if (!unusedWorktree) {
          deleteConfirmationPending.current = false;
        } else {
          const choice = await new Promise<SessionDeleteChoice>((resolve) => {
            setSessionDeleteDialog({ title: label, unusedWorktree, resolve });
          });
          deleteConfirmationPending.current = false;
          if (!choice.confirmed) {
            removingSessionIds.current.delete(sessionId);
            return false;
          }
          if (choice.deleteWorktree) deleteWorktreePath = unusedWorktree;
        }
      }
      invalidateLoadedSession(sessionId);
      pendingPersist.current.delete(sessionId);
      try {
        const remover = createSessionRemover({
          mode,
          scope: tabCloseScope,
          replacement: {
            harness: seed?.harness ?? "cursor",
            cwd: seed?.cwd ?? sidebarCwd,
            model: seed?.model,
            runtimeMode: seed?.runtimeMode,
            modelSettings: open?.modelSettings,
          },
          workspace: {
            snapshot: () => ({
              tabs: tabsRef.current,
              sessions: sessionsRef.current,
              activeTabId: activeTabIdRef.current,
              dirtyFiles: dirtyFilesRef.current,
            }),
            apply: (change) => {
              if (change.type === "stopped") {
                const next = sessionsRef.current.map((session) =>
                  session.id === sessionId ? change.session : session,
                );
                sessionsRef.current = next;
                setSessions(next);
                return;
              }

              if (change.type === "orchestrationReleased") {
                const released = sessionsRef.current.map((session) =>
                  releaseOrchestrationWorker(session, change.leadId),
                );
                sessionsRef.current = released;
                setSessions(released);
                for (const [id, cached] of loadedSessionCache.current) {
                  if (
                    releaseOrchestrationWorker(cached, change.leadId) !== cached
                  )
                    invalidateLoadedSession(id);
                }
                // Pending reads may still carry the deleted lead's ownership.
                for (const id of sessionLoads.current.keys()) {
                  invalidateLoadedSession(id);
                }
                for (const [id, pending] of pendingPersist.current) {
                  pendingPersist.current.set(
                    id,
                    releaseOrchestrationWorker(pending, change.leadId),
                  );
                }
                const releaseSummary = (entry: SessionSummary) =>
                  entry.orchestrationLeadId === change.leadId
                    ? { ...entry, orchestrationLeadId: undefined }
                    : entry;
                setHistory((current) => current.map(releaseSummary));
                setStoredLinkedSessions((current) =>
                  current.map(releaseSummary),
                );
                return;
              }

              const { removal } = change;
              lastPersisted.current.delete(sessionId);
              pendingPersist.current.delete(sessionId);
              const closingFiles = filesInWorkspaceTabs(removal.closedTabs);
              setDirtyFiles((current) => {
                const next = new Set(current);
                for (const file of closingFiles) next.delete(file.id);
                return next;
              });
              sessionsRef.current = removal.sessions;
              tabsRef.current = removal.tabs;
              setSessions(removal.sessions);
              setTabs(removal.tabs);
              if (removal.activeTabId !== activeTabIdRef.current) {
                activateTab(removal.activeTabId);
              }
              const activeTab = removal.tabs.find(
                (tab) => tab.id === removal.activeTabId,
              );
              setComposerFocused(
                removal.sessions.some(
                  (session) => session.id === activeTab?.focusedId,
                ),
              );
              if (change.mode === "archive") {
                if (change.session && shouldPersistSession(change.session)) {
                  rememberLoadedSession(
                    loadedSessionCache.current,
                    change.session,
                  );
                }
                const archived =
                  change.savedSummary ??
                  summary ??
                  (change.session && summaryFromSession(change.session));
                if (archived) {
                  setHistory((current) =>
                    mergeHistorySummary(current, {
                      ...archived,
                      archived: true,
                    }),
                  );
                }
              } else {
                setHistory((current) =>
                  current.filter((entry) => entry.id !== sessionId),
                );
                void refreshHistory(sidebarCwd);
              }
            },
          },
          confirm: async (closedTabs, removalMode) => {
            const files = filesInWorkspaceTabs(closedTabs);
            const unsaved = files.some(
              (file) =>
                isFilesystemTab(file) && dirtyFilesRef.current.has(file.id),
            );
            if (
              unsaved &&
              !(await confirmDiscardUnsaved(
                `${removalMode === "archive" ? "Archive" : "Delete"} this conversation with unsaved files?`,
              ))
            )
              return false;
            const terminals = files.filter((file) => file.terminal);
            return (
              terminals.length === 0 || (await confirmCloseTerminals(terminals))
            );
          },
          stop: stopSessionForRemoval,
        });
        const removed = await remover.remove(sessionId);
        if (removed && deleteWorktreePath && seed) {
          try {
            await onRemoveWorktree(seed.cwd, deleteWorktreePath, false);
          } catch (error) {
            void message(
              `The session was deleted. Its worktree was kept.\n\n${String(error)}\n\nYou can manage it in Settings → Worktrees.`,
              { title: "Watchman", kind: "warning" },
            );
          }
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
        removingSessionIds.current.delete(sessionId);
      }
    },
    [
      activateTab,
      history,
      invalidateLoadedSession,
      refreshHistory,
      sidebarCwd,
      stopSessionForRemoval,
      tabCloseScope,
      onRemoveWorktree,
    ],
  );

  const onArchiveHistorySession = useCallback(
    async (sessionId: string, archived: boolean) => {
      if (archived) return onRemoveHistorySession(sessionId, "archive");
      if (removingSessionIds.current.has(sessionId)) return false;
      try {
        await setSessionArchived(sessionId, false);
        setHistory((current) =>
          current.map((entry) =>
            entry.id === sessionId ? { ...entry, archived: false } : entry,
          ),
        );
        return true;
      } catch (error) {
        void message(
          `Could not unarchive this conversation.\n\n${String(error)}`,
          {
            title: "Watchman",
            kind: "error",
          },
        );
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
          activeTabId: activeTabIdRef.current,
          tabs: tabsRef.current,
          sessions: sessionsRef.current,
          projectTerminalFocused: projectTerminalFocusedRef.current,
          surfaceOpen: Boolean(
            searchViewOpenRef.current ||
            inboxViewOpenRef.current ||
            notesViewOpenRef.current ||
            automationsViewOpenRef.current ||
            memoryViewOpenRef.current ||
            networkViewOpenRef.current ||
            chatViewOpenRef.current ||
            Boolean(designViewOpenRef?.current) ||
            spaceViewOpenRef.current ||
            settingsOpenRef.current ||
            filePickerOpenRef.current ||
            whatsNewVersionRef.current,
          ),
        },
        (sessionId) => {
          void onArchiveHistorySession(sessionId, true);
        },
      );
    },
    [onArchiveHistorySession],
  );

  const onPinHistorySession = useCallback(
    async (sessionId: string, pinned: boolean) => {
      const open = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      if (open && shouldPersistSession(open)) {
        await upsertSession(open).catch(() => undefined);
      }
      await setSessionPinned(sessionId, pinned).catch(() => undefined);
      setHistory((current) => {
        const existing = current.find((entry) => entry.id === sessionId);
        if (existing) {
          return mergeProjectHistorySummary(current, { ...existing, pinned });
        }
        if (!open) return current;
        return mergeProjectHistorySummary(current, {
          ...summaryFromSession(open),
          pinned,
        });
      });
    },
    [],
  );

  const onSetHistorySessionLinkedWorkItem = useCallback(
    (sessionId: string, linkedWorkItem: LinkedWorkItem | undefined) => {
      const previousLinkedWorkItem =
        sessionsRef.current.find((session) => session.id === sessionId)
          ?.linkedWorkItem ??
        history.find((session) => session.id === sessionId)?.linkedWorkItem;
      invalidateLoadedSession(sessionId);
      loadedSessionCache.current.delete(sessionId);

      const nextSessions = sessionsRef.current.map((session) =>
        session.id === sessionId ? { ...session, linkedWorkItem } : session,
      );
      sessionsRef.current = nextSessions;
      setSessions(nextSessions);
      setHistory((current) =>
        current.map((session) =>
          session.id === sessionId ? { ...session, linkedWorkItem } : session,
        ),
      );
      setStoredLinkedSessions((current) =>
        linkedWorkItem
          ? current.map((session) =>
              session.id === sessionId
                ? { ...session, linkedWorkItem }
                : session,
            )
          : current.filter((session) => session.id !== sessionId),
      );
      setLinkedWorkItemPanels((current) => {
        if (!current.has(sessionId)) return current;
        const next = new Map(current);
        next.delete(sessionId);
        return next;
      });

      void setSessionLinkedWorkItem(sessionId, linkedWorkItem).catch(
        (error) => {
          const rolledBackSessions = sessionsRef.current.map((session) =>
            session.id === sessionId &&
            session.linkedWorkItem === linkedWorkItem
              ? { ...session, linkedWorkItem: previousLinkedWorkItem }
              : session,
          );
          sessionsRef.current = rolledBackSessions;
          setSessions(rolledBackSessions);
          setHistory((current) =>
            current.map((session) =>
              session.id === sessionId &&
              session.linkedWorkItem === linkedWorkItem
                ? { ...session, linkedWorkItem: previousLinkedWorkItem }
                : session,
            ),
          );
          setStoredLinkedSessions((current) =>
            previousLinkedWorkItem
              ? current.map((session) =>
                  session.id === sessionId
                    ? {
                        ...session,
                        linkedWorkItem: previousLinkedWorkItem,
                      }
                    : session,
                )
              : current.filter((session) => session.id !== sessionId),
          );
          void refreshHistory(sidebarCwd);
          void message(
            `Could not update this conversation's GitHub link.\n\n${String(error)}`,
            { title: "Watchman", kind: "error" },
          );
        },
      );
    },
    [history, invalidateLoadedSession, refreshHistory, sidebarCwd],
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
      await Promise.all(
        sessionIds.map((sessionId) => onPinHistorySession(sessionId, pinned)),
      );
    },
    [onPinHistorySession],
  );

  const onDeleteWorktreeSessions = useCallback(
    async (sessionIds: readonly string[]): Promise<boolean> => {
      for (const sessionId of sessionIds) {
        if (!(await onRemoveHistorySession(sessionId, "delete", true))) {
          return false;
        }
      }
      return true;
    },
    [onRemoveHistorySession],
  );

  const onDeleteHistorySession = useCallback(
    (sessionId: string) => onRemoveHistorySession(sessionId, "delete"),
    [onRemoveHistorySession],
  );

  // THE CARD'S X (`closeSession.ts`): removes the chat from Watchman through the
  // same removal as Delete, never touching memory; its worktree is merged and
  // cleared first, or nothing is closed and the reason is shown.
  const closingSessions = useRef(new Set<string>());
  // The chat as the X sees it: cold (`isCold`) and saved in memory
  // (`savedState.ts`), with what leaves Watchman counted from the chat. Read-only.
  const inspectForClose = useCallback(
    async (sessionId: string): Promise<Inspection> => {
      const open = sessionsRef.current.find((session) => session.id === sessionId);
      const summary = history.find((entry) => entry.id === sessionId);
      if (!open && !summary) return { kind: "blocked", reason: "This chat is no longer in the list." };
      if (removingSessionIds.current.has(sessionId) || switchingWorktrees.current.has(sessionId)) {
        return { kind: "blocked", reason: "This chat is being changed right now." };
      }
      const cold = isCold({
        busy: !!open?.busy || !!open?.pendingSwitch,
        needsApproval: !!open && sessionNeedsInput(open),
        queued: !!open?.queuedMessages?.length,
        updatedAt: summary?.updatedAt,
        now: Date.now(),
      });
      if (!cold) return { kind: "blocked", reason: "This chat is not cold: it was active within the last hour, or something is running or waiting in it." };
      // The open copy has every block; a saved one is read whole.
      const full = open ?? (await readSession(sessionId).catch(() => null));
      if (!full) return { kind: "blocked", reason: "This chat could not be read." };
      // `git_worktree_check_remove` has no route to the desktop from a phone or
      // browser, so a worktree chat could never get past its own check there.
      if (isWebClient() && full.worktreeCwd && !full.worktreeRemoved) {
        return { kind: "blocked", reason: "A chat with a worktree is removed from the desktop app." };
      }
      const whole = await withAllBlocks(full);
      if (!whole) return { kind: "blocked", reason: "The whole chat could not be loaded." };
      const saved = await sessionSavedState(whole);
      if (!saved.saved) return { kind: "blocked", reason: saved.reason };
      return {
        kind: "ready",
        saved,
        removal: removalCounts(whole),
        target: { cwd: whole.cwd, worktreeCwd: whole.worktreeCwd, worktreeRemoved: whole.worktreeRemoved },
      };
    },
    [history],
  );
  // Whether the card draws its X: cold and saved (`closeEligibility.ts` asks once per change).
  const canCloseHistorySession = useCallback(
    async (sessionId: string): Promise<boolean> => (await inspectForClose(sessionId)).kind === "ready",
    [inspectForClose],
  );
  // Where each running close is, for the card ("Saving to memory…"); the card's
  // X is off while it is in the map, so one card never starts a second close.
  const [closeStages, setCloseStages] = useState<ReadonlyMap<string, CloseStage>>(() => new Map());
  const onCloseHistorySession = useCallback(
    async (sessionId: string): Promise<boolean> => {
      if (
        closingSessions.current.has(sessionId) ||
        removingSessionIds.current.has(sessionId) ||
        switchingWorktrees.current.has(sessionId) ||
        deleteConfirmationPending.current
      )
        return false;
      const open = sessionsRef.current.find((session) => session.id === sessionId);
      const seed = open ?? history.find((entry) => entry.id === sessionId);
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
            openSessions: () => sessionsRef.current,
            confirm: (confirmation) => {
              deleteConfirmationPending.current = true;
              return new Promise<boolean>((resolve) => {
                setSessionDeleteDialog({
                  title,
                  close: confirmation,
                  resolve: (choice) => {
                    deleteConfirmationPending.current = false;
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
              checkRemoval: (project, path) => onCheckWorktreeRemoval(project, path, false),
              // Never forced; the one session using it is kept until it is removed next.
              remove: (project, path) => onRemoveWorktree(project, path, false, true),
            },
            removeSession: (id) => onRemoveHistorySession(id, "delete", true),
          },
        );
        // Shown in the app's own notices, which a phone has too (the dialog
        // plugin's box has no route there).
        if (outcome.kind === "blocked")
          reportError(closeNoticeKey(sessionId), "Could not remove this chat", {
            say: "This chat was not removed. Read why below, fix it, then try again.",
            details: outcome.reason,
          });
        else clearError(closeNoticeKey(sessionId));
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
    },
    [
      history,
      inspectForClose,
      onCheckWorktreeRemoval,
      onRemoveHistorySession,
      onRemoveWorktree,
    ],
  );

  const onDeleteHistorySessions = useCallback(
    async (sessionIds: readonly string[]) => {
      if (sessionIds.length === 0) return;
      if (
        !window.confirm(
          `Delete ${sessionIds.length} selected conversations? This can’t be undone.`,
        )
      )
        return;
      for (const sessionId of sessionIds) {
        if (!(await onRemoveHistorySession(sessionId, "delete", true))) break;
      }
    },
    [onRemoveHistorySession],
  );

  const sessionIdsInTitleTab = useCallback((tabId: string): string[] => {
    const tab = tabsRef.current.find((entry) => entry.id === tabId);
    if (!tab) return [];
    const openSessionIds = new Set(
      sessionsRef.current.map((session) => session.id),
    );
    return leafIds(tab.layout).filter((id) => openSessionIds.has(id));
  }, []);

  const onArchiveTitleTab = useCallback(
    (tabId: string) => {
      const sessionIds = sessionIdsInTitleTab(tabId);
      void onArchiveHistorySessions(sessionIds, true);
    },
    [onArchiveHistorySessions, sessionIdsInTitleTab],
  );

  const onDeleteTitleTab = useCallback(
    (tabId: string) => {
      const sessionIds = sessionIdsInTitleTab(tabId);
      if (sessionIds.length === 1) {
        void onDeleteHistorySession(sessionIds[0]);
      } else if (sessionIds.length > 1) {
        void onDeleteHistorySessions(sessionIds);
      }
    },
    [onDeleteHistorySession, onDeleteHistorySessions, sessionIdsInTitleTab],
  );

  return {
    onArchiveHistorySession,
    onArchiveFocusedSession,
    onPinHistorySession,
    onSetHistorySessionLinkedWorkItem,
    onArchiveHistorySessions,
    onPinHistorySessions,
    onDeleteWorktreeSessions,
    onDeleteHistorySession,
    onCloseHistorySession,
    canCloseHistorySession,
    closeStages,
    onDeleteHistorySessions,
    onArchiveTitleTab,
    onDeleteTitleTab,
  };
}
