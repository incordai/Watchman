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
  removeOrchestrationWorktree,
  removeWorktree,
  reviewWorktreeMerge,
  staleOrchestrationWorktrees,
  worktreeSessionIds,
  type Worktree,
} from "../../features/source-control/model/worktrees";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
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

async function stopWorktreeSessionForRemoval(
  input: WorktreeRemovalInput,
  id: string,
  forgottenIds: Set<string>,
): Promise<void> {
  await input.stopSessionForRemoval(id);
  const session = input.sessionsRef.current.find((entry) => entry.id === id);
  if (!session) return;
  await flushSessionCheckpoint(id);
  forgottenIds.add(id);
  for (const harness of sessionChildHarnesses(session)) {
    await forgetHarnessSession(harness, id);
  }
  const latest = input.sessionsRef.current.find((entry) => entry.id === id);
  if (!latest) return;
  const stopped = {
    ...stopStreaming(latest),
    busy: false,
    queueStatus: "paused" as const,
    pendingQuestion: undefined,
  };
  input.sessionsRef.current = input.sessionsRef.current.map((entry) =>
    entry.id === id ? stopped : entry,
  );
  input.setSessions(input.sessionsRef.current);
  if (shouldPersistSession(stopped)) await upsertSession(stopped);
}

function detachRemovedWorktreeSessions(
  input: WorktreeRemovalInput,
  affected: Set<string>,
  projectCwd: string,
  path: string,
): void {
  if (isEqualOrInside(input.projectCwdRef.current, path)) {
    input.setProjectCwd(projectCwd);
    input.setRecents(rememberProject(projectCwd));
  }
  for (const id of affected) {
    input.invalidateLoadedSession(id);
    input.pendingPersist.current.delete(id);
    input.lastPersisted.current.delete(id);
  }
  input.sessionsRef.current = input.sessionsRef.current.map((session) =>
    affected.has(session.id)
      ? detachSessionWorktree(session, projectCwd, path)
      : session,
  );
  input.setSessions(input.sessionsRef.current);
  const patchSummary = (entry: SessionSummary) =>
    affected.has(entry.id)
      ? detachSessionWorktree(entry, projectCwd, path)
      : entry;
  input.setHistory((current) => current.map(patchSummary));
  input.setStoredLinkedSessions((current) => current.map(patchSummary));
  for (const id of affected) notifyReviewChanged(id);
}

function rebindFailedRemovalSessions(
  sessions: Session[],
  forgottenIds: Set<string>,
): void {
  const kept = sessions.filter(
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
}

async function executeRemoveWorktree(params: {
  input: WorktreeRemovalInput;
  checkOpenWorktreeFiles: (path: string) => void;
  onCheckWorktreeRemoval: (cwd: string, path: string, force: boolean) => Promise<void>;
  cwd: string;
  path: string;
  force: boolean;
  keepSessions: boolean;
}): Promise<void> {
  const { input, checkOpenWorktreeFiles, onCheckWorktreeRemoval, cwd, path, force, keepSessions } =
    params;
  if (input.removingWorktreePaths.current.has(path)) {
    throw new Error("This worktree is already being deleted.");
  }
  input.removingWorktreePaths.current.add(path);
  const lockedIds = new Set<string>();
  const forgottenIds = new Set<string>();
  try {
    const switching = [...input.switchingWorktrees.current.values()].some((target) =>
      isEqualOrInside(target, path),
    );
    if (switching) {
      throw new Error(
        "A session is selecting this worktree. Try deleting it again once selection finishes.",
      );
    }
    await onCheckWorktreeRemoval(cwd, path, force);
    const listed = await listWorktrees(cwd);
    const tree = listed.worktrees.find((entry) => pathKey(entry.path) === pathKey(path));
    if (!tree) throw new Error("This worktree is no longer available.");
    const ids = worktreeSessionIds(tree, input.sessionsRef.current);
    if (!keepSessions && ids.length) {
      throw new Error("Move or delete the sessions using this worktree first.");
    }
    const busyChanging = ids.some(
      (id) =>
        input.removingSessionIds.current.has(id) || input.switchingWorktrees.current.has(id),
    );
    if (busyChanging) {
      throw new Error(
        "Wait for these sessions to finish changing before deleting the worktree.",
      );
    }
    for (const id of ids) {
      input.removingSessionIds.current.add(id);
      lockedIds.add(id);
      input.pendingPersist.current.delete(id);
      input.invalidateLoadedSession(id);
    }
    for (const id of ids) {
      await stopWorktreeSessionForRemoval(input, id, forgottenIds);
    }
    await flushSessionWrites();
    checkOpenWorktreeFiles(path);
    const removed = await removeWorktree(cwd, path, force, keepSessions);
    const affected = new Set([...ids, ...removed.sessionIds]);
    detachRemovedWorktreeSessions(input, affected, removed.projectCwd, path);
  } catch (error) {
    rebindFailedRemovalSessions(input.sessionsRef.current, forgottenIds);
    throw error;
  } finally {
    input.removingWorktreePaths.current.delete(path);
    for (const id of lockedIds) input.removingSessionIds.current.delete(id);
  }
}

async function runWorktreeCardAction(
  path: string,
  title: string,
  action: () => Promise<void>,
): Promise<void> {
  const key = `worktree:finish:${pathKey(path)}`;
  try {
    await action();
    clearError(key);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return;
    reportError(key, title, {
      say: "That did not finish. Close anything using the folder, then try again.",
      details: reasonText(error),
    });
  }
}

async function locateWorktreeAndMain(
  cwd: string,
  path: string,
): Promise<{ tree: Worktree; project: string }> {
  const trees = (await listWorktrees(cwd)).worktrees;
  const tree = trees.find((entry) => pathKey(entry.path) === pathKey(path));
  if (!tree) throw new Error("This worktree is no longer available.");
  const main = trees.find((entry) => entry.isMain);
  return { tree, project: main?.path ?? cwd };
}

function buildWorktreeActions(
  sessionsRef: MutableRefObject<Session[]>,
  onRemoveWorktree: (
    cwd: string,
    path: string,
    force: boolean,
    keepSessions?: boolean,
  ) => Promise<void>,
): WorktreeActions {
  const sessionsIn = (path: string) =>
    sessionsRef.current.filter(
      (session) =>
        !session.worktreeRemoved && isEqualOrInside(sessionWorkCwd(session), path),
    );
  const assertIdle = (path: string) => {
    if (sessionsIn(path).some((s) => s.busy || sessionNeedsInput(s))) {
      throw new Error("An agent is still working in this worktree. Wait for it to finish.");
    }
  };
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
  const confirmOrJudgeMerge = async (
    project: string,
    review: Awaited<ReturnType<typeof reviewWorktreeMerge>>,
    conversations: Array<Session | SessionSummary>,
    ui: Parameters<WorktreeActions["merge"]>[2],
  ): Promise<boolean> => {
    if (ui.overrule) return ui.confirm(review);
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
      return false;
    }
    return judgement.kind === "approved" || (await ui.confirm(review, judgement.why));
  };
  return {
    merge: (cwd, path, ui) =>
      runWorktreeCardAction(path, "Could not merge the worktree", async () => {
        try {
          assertIdle(path);
          const { tree, project } = await locateWorktreeAndMain(cwd, path);
          if (!tree.branch) throw new Error("This worktree has no branch to merge.");
          const conversations = await conversationsIn(project, path);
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
          if (!(await confirmOrJudgeMerge(project, review, conversations, ui))) return;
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
      runWorktreeCardAction(path, "Could not discard the worktree", async () => {
        assertIdle(path);
        const { project } = await locateWorktreeAndMain(cwd, path);
        await onRemoveWorktree(project, path, true, true);
      }),
  };
}

async function sweepFinishedProjectWorktrees(
  sessionsRef: MutableRefObject<Session[]>,
  recents: Recents,
  onRemoveWorktree: (
    cwd: string,
    path: string,
    force: boolean,
    keepSessions?: boolean,
  ) => Promise<void>,
  isStopped: () => boolean,
): Promise<void> {
  const projects = recents
    .map((project) => project.path)
    .filter((path) => path && path !== "~")
    .slice(0, WORKTREE_SWEEP_PROJECTS);
  for (const project of projects) {
    if (isStopped()) return;
    let trees: Worktree[];
    try {
      trees = (await listWorktrees(project)).worktrees;
    } catch {
      continue;
    }
    for (const tree of finishedAgentWorktrees(trees, sessionsRef.current)) {
      if (isStopped()) return;
      try {
        await onRemoveWorktree(project, tree.path, false, true);
      } catch (error) {
        console.warn(`Kept finished worktree ${tree.path}:`, error);
      }
    }
    // Global auto-cleanup for stale/failed orchestrator subagent worktrees (`mc-orch-*`) across every project.
    const activeOrchPaths = new Set<string>();
    for (const run of orchestrator.snapshot()) {
      if (run.status !== "active" && run.status !== "paused") continue;
      for (const task of run.tasks) {
        if (task.workspace?.kind === "worktree" && task.workspace.checkoutCwd) {
          activeOrchPaths.add(pathKey(task.workspace.checkoutCwd));
        }
      }
    }
    for (const tree of staleOrchestrationWorktrees(trees, sessionsRef.current, activeOrchPaths)) {
      if (isStopped()) return;
      try {
        await removeOrchestrationWorktree(project, tree.path);
      } catch (error) {
        console.warn(`Kept stale orchestration worktree ${tree.path}:`, error);
      }
    }
  }
}

function useFinishedWorktreesSweep(
  sessionsRef: MutableRefObject<Session[]>,
  recents: Recents,
  onRemoveWorktree: (
    cwd: string,
    path: string,
    force: boolean,
    keepSessions?: boolean,
  ) => Promise<void>,
): void {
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
        const current = worktreeCleanup.current;
        await sweepFinishedProjectWorktrees(
          sessionsRef,
          current.recents,
          current.onRemoveWorktree,
          () => stopped,
        );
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
}

export function useWorktreeRemoval(input: WorktreeRemovalInput) {
  const checkOpenWorktreeFiles = useCallback((path: string) => {
    assertWorktreeFilesClosed(path, [
      ...filesInWorkspaceTabs(input.tabsRef.current),
      ...input.projectTerminalsRef.current.flatMap((dock) => dock.pane.files),
    ]);
  }, []);

  const onCheckWorktreeRemoval = useCallback(
    async (cwd: string, path: string, force: boolean) => {
      checkOpenWorktreeFiles(path);
      await checkWorktreeRemoval(cwd, path, force);
      checkOpenWorktreeFiles(path);
    },
    [checkOpenWorktreeFiles],
  );

  const onRemoveWorktree = useCallback(
    (cwd: string, path: string, force: boolean, keepSessions = false) =>
      executeRemoveWorktree({
        input,
        checkOpenWorktreeFiles,
        onCheckWorktreeRemoval,
        cwd,
        path,
        force,
        keepSessions,
      }),
    [
      checkOpenWorktreeFiles,
      input.invalidateLoadedSession,
      onCheckWorktreeRemoval,
      input.stopSessionForRemoval,
    ],
  );

  const worktreeActions = useMemo<WorktreeActions>(
    () => buildWorktreeActions(input.sessionsRef, onRemoveWorktree),
    [onRemoveWorktree],
  );

  useFinishedWorktreesSweep(input.sessionsRef, input.recents, onRemoveWorktree);

  return { checkOpenWorktreeFiles, onCheckWorktreeRemoval, onRemoveWorktree, worktreeActions };
}
