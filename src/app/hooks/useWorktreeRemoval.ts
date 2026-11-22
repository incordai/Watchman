// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import {
  bindHarnessSession,
  forgetHarnessSession,
  stopStreaming,
} from "../../integrations/harness";
import {
  sessionDisplayTitle,
  sessionNeedsInput,
  sessionWorkCwd,
  type Session,
} from "../../features/sessions/model/session";
import {
  flushSessionWrites,
  listSessionsByProject,
  shouldPersistSession,
  upsertSession,
  type SessionSummary,
} from "../../features/sessions/data/sessionStore";
import { sessionChildHarnesses } from "../../features/sessions/model/handoff";
import {
  flushSessionCheckpoint,
  notifyReviewChanged,
} from "../../features/sessions/model/checkpoint";
import {
  assertWorktreeFilesClosed,
  checkWorktreeRemoval,
  detachSessionWorktree,
  finishedAgentWorktrees,
  listWorktrees,
  mergeWorktree,
  removeWorktree,
  reviewWorktreeMerge,
  worktreeSessionIds,
  type Worktree,
} from "../../features/source-control/model/worktrees";
import {
  worktreeCommitMessage,
  type WorktreeActions,
} from "../../features/source-control/model/worktreeActivity";
import { judgeMerge } from "../../features/source-control/model/mergeJudge";
import { rememberProject } from "../../features/projects/model/recents";
import type { ProjectTerminalDock as ProjectTerminal } from "../../features/projects/model/projectTerminal";
import type { WorkspaceTab } from "../../features/workspace/model/layout";
import {
  loadCleanFinishedWorktrees,
  subscribeCleanFinishedWorktrees,
} from "../../features/settings/model/settings";
import { clearError, reasonText, reportError } from "../../features/notifications/model/errorNotices";
import { gitCommit, gitStageAll } from "../../platform/tauri/fs";
import { isEqualOrInside, pathKey } from "../../shared/lib/paths";
import { bindResumedSessions } from "../model/appLifecycle";
import { filesInWorkspaceTabs } from "../workspaceSessionModel";

/*
 * REMOVING WORKTREES (`App.tsx` Workspace): deleting a worktree (refused
 * while a file or terminal is open in it, a session is switching to it, or
 * sessions still use it unless they are kept), the worktree card's merge and
 * discard (`WorktreeActions`, merge judged first by `mergeJudge.ts`), and the
 * background sweep of finished agent worktrees (Settings → Worktrees).
 * `checkOpenWorktreeFiles` is also used by the orchestration host's worker
 * cleanup (`useOrchestrationHost.ts`).
 */

/** Finished-worktree cleanup: first sweep after launch, then periodically, at most this often, over this many recent projects. */
const WORKTREE_SWEEP_FIRST_MS = 30_000;
const WORKTREE_SWEEP_EVERY_MS = 10 * 60_000;
const WORKTREE_SWEEP_MIN_GAP_MS = 2 * 60_000;
const WORKTREE_SWEEP_PROJECTS = 12;

type Recents = ReturnType<typeof rememberProject>;

export type WorktreeRemovalInput = {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  projectTerminalsRef: MutableRefObject<ProjectTerminal[]>;
  removingWorktreePaths: MutableRefObject<Set<string>>;
  switchingWorktrees: MutableRefObject<Map<string, string>>;
  removingSessionIds: MutableRefObject<Set<string>>;
  pendingPersist: MutableRefObject<Map<string, Session>>;
  lastPersisted: MutableRefObject<Map<string, string>>;
  invalidateLoadedSession: (sessionId: string) => void;
  stopSessionForRemoval: (sessionId: string) => Promise<Session | undefined>;
  projectCwdRef: MutableRefObject<string>;
  setProjectCwd: Dispatch<SetStateAction<string>>;
  recents: Recents;
  setRecents: Dispatch<SetStateAction<Recents>>;
  setHistory: Dispatch<SetStateAction<SessionSummary[]>>;
  setStoredLinkedSessions: Dispatch<SetStateAction<SessionSummary[]>>;
};

export function useWorktreeRemoval(input: WorktreeRemovalInput) {
  const {
    sessionsRef,
    setSessions,
    tabsRef,
    projectTerminalsRef,
    removingWorktreePaths,
    switchingWorktrees,
    removingSessionIds,
    pendingPersist,
    lastPersisted,
    invalidateLoadedSession,
    stopSessionForRemoval,
    projectCwdRef,
    setProjectCwd,
    recents,
    setRecents,
    setHistory,
    setStoredLinkedSessions,
  } = input;

  const checkOpenWorktreeFiles = useCallback((path: string) => {
    assertWorktreeFilesClosed(path, [
      ...filesInWorkspaceTabs(tabsRef.current),
      ...projectTerminalsRef.current.flatMap((dock) => dock.pane.files),
    ]);
  }, []);

  const onCheckWorktreeRemoval = useCallback(
    async (cwd: string, path: string, force: boolean) => {
      checkOpenWorktreeFiles(path);
      await checkWorktreeRemoval(cwd, path, force);
      // Re-read UI state after the native check, before deleting sessions.
      checkOpenWorktreeFiles(path);
    },
    [checkOpenWorktreeFiles],
  );

  const onRemoveWorktree = useCallback(
    async (cwd: string, path: string, force: boolean, keepSessions = false) => {
      if (removingWorktreePaths.current.has(path)) {
        throw new Error("This worktree is already being deleted.");
      }
      removingWorktreePaths.current.add(path);
      const lockedIds = new Set<string>();
      const forgottenIds = new Set<string>();
      try {
        if (
          [...switchingWorktrees.current.values()].some((target) =>
            isEqualOrInside(target, path),
          )
        ) {
          throw new Error(
            "A session is selecting this worktree. Try deleting it again once selection finishes.",
          );
        }
        await onCheckWorktreeRemoval(cwd, path, force);
        const listed = await listWorktrees(cwd);
        const tree = listed.worktrees.find(
          (entry) => pathKey(entry.path) === pathKey(path),
        );
        if (!tree) throw new Error("This worktree is no longer available.");
        const ids = worktreeSessionIds(tree, sessionsRef.current);
        if (!keepSessions && ids.length) {
          throw new Error(
            "Move or delete the sessions using this worktree first.",
          );
        }
        if (
          ids.some(
            (id) =>
              removingSessionIds.current.has(id) ||
              switchingWorktrees.current.has(id),
          )
        ) {
          throw new Error(
            "Wait for these sessions to finish changing before deleting the worktree.",
          );
        }
        for (const id of ids) {
          removingSessionIds.current.add(id);
          lockedIds.add(id);
          pendingPersist.current.delete(id);
          invalidateLoadedSession(id);
        }
        for (const id of ids) {
          await stopSessionForRemoval(id);
          const session = sessionsRef.current.find((entry) => entry.id === id);
          if (!session) continue;
          await flushSessionCheckpoint(id);
          forgottenIds.add(id);
          for (const harness of sessionChildHarnesses(session)) {
            await forgetHarnessSession(harness, id);
          }
          const latest = sessionsRef.current.find((entry) => entry.id === id);
          if (!latest) continue;
          const stopped = {
            ...stopStreaming(latest),
            busy: false,
            queueStatus: "paused" as const,
            pendingQuestion: undefined,
          };
          sessionsRef.current = sessionsRef.current.map((entry) =>
            entry.id === id ? stopped : entry,
          );
          setSessions(sessionsRef.current);
          if (shouldPersistSession(stopped)) await upsertSession(stopped);
        }
        await flushSessionWrites();
        checkOpenWorktreeFiles(path);
        const removed = await removeWorktree(cwd, path, force, keepSessions);
        const affected = new Set([...ids, ...removed.sessionIds]);
        if (isEqualOrInside(projectCwdRef.current, path)) {
          setProjectCwd(removed.projectCwd);
          setRecents(rememberProject(removed.projectCwd));
        }
        for (const id of affected) {
          invalidateLoadedSession(id);
          pendingPersist.current.delete(id);
          lastPersisted.current.delete(id);
        }
        sessionsRef.current = sessionsRef.current.map((session) =>
          affected.has(session.id)
            ? detachSessionWorktree(session, removed.projectCwd, path)
            : session,
        );
        setSessions(sessionsRef.current);
        const patchSummary = (entry: SessionSummary) =>
          affected.has(entry.id)
            ? detachSessionWorktree(entry, removed.projectCwd, path)
            : entry;
        setHistory((current) => current.map(patchSummary));
        setStoredLinkedSessions((current) => current.map(patchSummary));
        for (const id of affected) notifyReviewChanged(id);
      } catch (error) {
        // Removal may fail after idle agent processes were stopped. Rebind
        // their saved threads so the unchanged working copy can still resume.
        const kept = sessionsRef.current.filter(
          (session) => forgottenIds.has(session.id) && !session.worktreeRemoved,
        );
        bindResumedSessions(kept);
        for (const session of kept) {
          const pending = session.pendingSwitch;
          if (pending?.fromProviderSessionId) {
            bindHarnessSession(
              pending.from,
              session.id,
              pending.fromProviderSessionId,
              sessionWorkCwd(session),
              pending.fromProviderAccountId,
              session.blocks,
            );
          }
        }
        throw error;
      } finally {
        removingWorktreePaths.current.delete(path);
        for (const id of lockedIds) removingSessionIds.current.delete(id);
      }
    },
    [
      checkOpenWorktreeFiles,
      invalidateLoadedSession,
      onCheckWorktreeRemoval,
      stopSessionForRemoval,
    ],
  );

  // Finishing a worktree from its card. Both refuse while an agent there is
  // working or waiting on you, and keep the branch and the conversations; a
  // failure is reported and leaves the worktree. A merge is judged first by
  // the owner's Incord proxy (features/source-control/model/mergeJudge).
  const worktreeActions = useMemo<WorktreeActions>(() => {
    const sessionsIn = (path: string) =>
      sessionsRef.current.filter(
        (session) =>
          !session.worktreeRemoved &&
          isEqualOrInside(sessionWorkCwd(session), path),
      );
    const assertIdle = (path: string) => {
      if (sessionsIn(path).some((s) => s.busy || sessionNeedsInput(s)))
        throw new Error("An agent is still working in this worktree. Wait for it to finish.");
    };
    // The card's folder may be any working copy of the repository (the open
    // conversation's worktree); act from the main checkout, where the
    // project's conversations are filed.
    const locate = async (cwd: string, path: string) => {
      const trees = (await listWorktrees(cwd)).worktrees;
      const tree = trees.find((entry) => pathKey(entry.path) === pathKey(path));
      if (!tree) throw new Error("This worktree is no longer available.");
      const main = trees.find((entry) => entry.isMain);
      return { tree, project: main?.path ?? cwd };
    };
    const run = async (
      path: string,
      title: string,
      action: () => Promise<void>,
    ) => {
      const key = `worktree:finish:${pathKey(path)}`;
      try {
        await action();
        clearError(key);
      } catch (error) {
        // Cancelled by the owner: nothing went wrong.
        if (error instanceof DOMException && error.name === "AbortError") return;
        reportError(key, title, {
          say: "That did not finish. Close anything using the folder, then try again.",
          details: reasonText(error),
        });
      }
    };
    // The conversations that worked in a worktree, open or saved (the store
    // has every one; the sidebar's list is one project's).
    const conversationsIn = async (project: string, path: string) => {
      const open = sessionsIn(path);
      const saved = (await listSessionsByProject(project)).filter(
        (entry) =>
          !open.some((session) => session.id === entry.id) &&
          !!entry.worktreeCwd &&
          isEqualOrInside(entry.worktreeCwd, path),
      );
      return [...open, ...saved];
    };
    return {
      merge: (cwd, path, ui) =>
        run(path, "Could not merge the worktree", async () => {
          try {
            assertIdle(path);
            const { tree, project } = await locate(cwd, path);
            if (!tree.branch) throw new Error("This worktree has no branch to merge.");
            const conversations = await conversationsIn(project, path);
            // The work is judged as a commit, so the exact commit judged is the one merged.
            if (tree.dirty) {
              await gitStageAll(path);
              await gitCommit(path, worktreeCommitMessage(tree.branch, conversations));
            }
            const review = await reviewWorktreeMerge(project, path);
            if (review.conflicts.length) {
              throw new Error(
                `${review.branch} and ${review.target} both changed ${review.conflicts.join(", ")}. Nothing was merged; bring ${review.target} into the worktree and resolve it there first.`,
              );
            }
            let agreed: boolean;
            if (ui.overrule) {
              agreed = await ui.confirm(review);
            } else {
              const asked = [
                ...new Set(conversations.map((c) => sessionDisplayTitle(c.title, c.harness))),
              ];
              const judgement = await judgeMerge({
                review,
                project,
                asked,
                onStatus: ui.onProgress,
                signal: ui.signal,
              });
              if (judgement.kind === "declined") {
                ui.onProgress({ kind: "declined", by: judgement.by, reason: judgement.reason });
                return;
              }
              agreed =
                judgement.kind === "approved" || (await ui.confirm(review, judgement.why));
            }
            if (!agreed) return;
            assertIdle(path);
            ui.onProgress({ kind: "merging" });
            await mergeWorktree(project, path, review.head);
            await onRemoveWorktree(project, path, false, true);
            ui.onProgress(null);
          } catch (error) {
            ui.onProgress(null);
            throw error;
          }
        }),
      discard: (cwd, path) =>
        run(path, "Could not discard the worktree", async () => {
          assertIdle(path);
          const { project } = await locate(cwd, path);
          await onRemoveWorktree(project, path, true, true);
        }),
    };
  }, [onRemoveWorktree]);

  // Finished agent worktrees go on their own (Settings → Worktrees): work in
  // the main branch, clean, and no open conversation working there; another
  // tool's agent worktrees also untouched for a while (worktrees.ts
  // `finishedAgentWorktrees`). Recent projects are swept
  // shortly after launch, every ten minutes, and when the window regains
  // focus; one sweep at a time, and a worktree that cannot go yet (a file or
  // terminal still open in it) is simply tried again next time.
  const cleanFinishedWorktrees = useSyncExternalStore(
    subscribeCleanFinishedWorktrees,
    loadCleanFinishedWorktrees,
    () => true,
  );
  const worktreeCleanup = useRef({ recents, onRemoveWorktree });
  worktreeCleanup.current = { recents, onRemoveWorktree };
  useEffect(() => {
    if (!cleanFinishedWorktrees) return;
    let stopped = false;
    let running = false;
    let lastSweep = 0;
    const sweep = async () => {
      if (stopped || running || Date.now() - lastSweep < WORKTREE_SWEEP_MIN_GAP_MS) return;
      running = true;
      lastSweep = Date.now();
      try {
        const { recents, onRemoveWorktree } = worktreeCleanup.current;
        const projects = recents
          .map((project) => project.path)
          .filter((path) => path && path !== "~")
          .slice(0, WORKTREE_SWEEP_PROJECTS);
        for (const project of projects) {
          if (stopped) return;
          let trees: Worktree[];
          try {
            trees = (await listWorktrees(project)).worktrees;
          } catch {
            continue; // Not a Git repository, or gone.
          }
          for (const tree of finishedAgentWorktrees(trees, sessionsRef.current)) {
            if (stopped) return;
            try {
              await onRemoveWorktree(project, tree.path, false, true);
            } catch (error) {
              console.warn(`Kept finished worktree ${tree.path}:`, error);
            }
          }
        }
      } finally {
        running = false;
      }
    };
    const first = window.setTimeout(() => void sweep(), WORKTREE_SWEEP_FIRST_MS);
    const every = window.setInterval(() => void sweep(), WORKTREE_SWEEP_EVERY_MS);
    const onFocus = () => void sweep();
    window.addEventListener("focus", onFocus);
    return () => {
      stopped = true;
      window.clearTimeout(first);
      window.clearInterval(every);
      window.removeEventListener("focus", onFocus);
    };
  }, [cleanFinishedWorktrees]);

  return { checkOpenWorktreeFiles, onCheckWorktreeRemoval, onRemoveWorktree, worktreeActions };
}
