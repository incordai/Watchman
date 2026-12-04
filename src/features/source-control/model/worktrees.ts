// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { appendReadyHandoff } from "../../sessions/model/handoff";
import { notifyGitChanged } from "../../../platform/tauri/fs";
import { isFilesystemTab, type FilePaneTab } from "../../workspace/model/layout";
import { isEqualOrInside, pathKey } from "../../../shared/lib/paths";
import { isBlankSession } from "../../projects/model/projectReturn";
import { newSession, sessionWorkCwd, type Session } from "../../sessions/model/session";
import { reportError } from "../../notifications/model/errorNotices";

export type Worktree = {
  path: string;
  branch: string | null;
  head: string;
  isMain: boolean;
  locked: boolean;
  prunable: boolean;
  missing: boolean;
  dirty: boolean | null;
  unpushed: number | null;
  /**
   * Its work is already in the main checkout's branch: merged, or brought in
   * by a squash, cherry-pick or rebase. Absent for the main checkout or when
   * Git could not tell.
   */
  merged?: boolean;
  /** When Git last touched this worktree (ms): a checkout, commit or staged change. Absent for the main checkout. */
  lastActive?: number;
  sessionIds: string[];
  /** Saved conversations here that are not archived, open in a tab or not: the worktree is still in use. */
  unarchivedSessionIds?: string[];
  /** Git-ignored files copied in from `.worktreeinclude` when it was created. */
  included?: string[];
  /** Why `.worktreeinclude` files were not copied; the worktree was still made. */
  includeError?: string;
};
export type Worktrees = { worktrees: Worktree[]; defaultRoot: string };

export const listWorktrees = (cwd: string) =>
  invoke<Worktrees>("git_worktrees", { cwd });

/**
 * Whether a session's worktree folder is still on disk. A failed check
 * answers true: the turn then runs as before and reports its own error.
 */
export const worktreePresent = (path: string) =>
  invoke<boolean>("worktree_present", { path }).catch(() => true);

/** The message for a turn sent into a worktree that was removed outside Watchman. */
export const worktreeGoneMessage = (path: string) =>
  `The working copy ${path} no longer exists; it was removed outside Watchman. ` +
  "Choose another working copy below to continue this conversation there.";

/** When the repository's set of worktrees last changed (ms; 0 for none): cheap to poll. */
export const worktreesStamp = (cwd: string) =>
  invoke<number>("git_worktrees_stamp", { cwd });

export async function createWorktree(
  cwd: string,
  branch: string,
  base: string,
  existing: boolean,
) {
  const tree = await invoke<Worktree>("git_worktree_create", {
    cwd,
    branch,
    base,
    existing,
  });
  notifyGitChanged();
  if (tree.includeError) {
    reportError(
      `worktree:include:${tree.path}`,
      "Worktree created without its local files",
      {
        say: "The worktree was created, but your local files (like .env) were not copied into it. Copy them over by hand if you need them.",
        details: `${tree.includeError}. Files listed in .worktreeinclude (like .env) were not copied into ${tree.path}.`,
      },
    );
  }
  return tree;
}

export async function createOrchestrationWorktree(
  cwd: string,
  branch: string,
) {
  const tree = await invoke<Worktree>("git_orchestration_worktree_create", {
    cwd,
    branch,
  });
  notifyGitChanged();
  return tree;
}

/**
 * Rename a session's new worktree branch to the name drawn from its first
 * message. Called by `useSubmitSession` once the model's name comes back;
 * calls `git_worktree_rename_branch` (worktrees.rs rename_branch) and
 * `notifyGitChanged`. `expected` is the temporary branch the worktree was
 * created with (`temporaryWorktreeBranchName`): a late name replaces only
 * that, so a branch the owner renamed meanwhile, or one that already exists,
 * is kept and the call rejects.
 */
export async function renameWorktreeBranch(
  cwd: string,
  path: string,
  expected: string,
  branch: string,
) {
  const tree = await invoke<Worktree>("git_worktree_rename_branch", {
    cwd,
    path,
    expected,
    branch,
  });
  notifyGitChanged();
  return tree;
}

export function temporaryWorktreeBranchName(
  id: string = crypto.randomUUID(),
): string {
  const token = id
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 8)
    .toLowerCase();
  return `mc/${token || Date.now().toString(36)}`;
}

export function orchestrationWorktreeBranchName(id: string): string {
  const token = id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12).toLowerCase();
  return `mc/orch-${token || Date.now().toString(36)}`;
}

export function namedWorktreeBranch(fragment: string): string | null {
  const clean = fragment
    .trim()
    .replace(/^(?:mc|watchman)\/+/, "")
    .replace(/^\/+|\/+$/g, "");
  return clean ? `mc/${clean}` : null;
}

/**
 * How long another tool's agent worktree must sit untouched before it counts
 * as finished: Watchman cannot see that tool's agents, and one just started
 * is clean and level with the main branch like a finished one.
 */
export const OTHER_TOOL_IDLE_MS = 2 * 60 * 60_000;

/** Where another agent tool keeps the worktrees it makes for its agents, inside the project. */
const OTHER_TOOL_WORKTREE_DIR = "/.claude/worktrees/";

/**
 * Whether an agent made this worktree: Watchman (an `mc/` branch, not the
 * Orchestrator's `mc/orch-`, which it removes itself), or another agent tool
 * in its own folder of the project, untouched for `OTHER_TOOL_IDLE_MS`.
 */
export function agentMade(tree: Worktree, mainPath: string | undefined, now: number): boolean {
  if (tree.branch?.startsWith("mc/")) return !tree.branch.startsWith("mc/orch-");
  return (
    !!tree.branch &&
    !!mainPath &&
    pathKey(tree.path).startsWith(pathKey(mainPath) + OTHER_TOOL_WORKTREE_DIR) &&
    tree.lastActive !== undefined &&
    now - tree.lastActive >= OTHER_TOOL_IDLE_MS
  );
}

/**
 * The worktrees an agent made that can go with nothing lost: no uncommitted
 * change, its work already in the main checkout's branch, and no
 * conversation working there except archived ones — counting saved
 * conversations that are not open in a tab, which can be reopened at any
 * time. Worktrees the user made by hand are never picked, nor any Git could
 * not vouch for. Read by the cleanup sweep in App.tsx, which removes each
 * through `git_worktree_remove` (worktrees.rs).
 */
export function finishedAgentWorktrees(
  trees: readonly Worktree[],
  sessions: readonly Pick<Session, "cwd" | "worktreeCwd" | "worktreeRemoved">[],
  now: number = Date.now(),
): Worktree[] {
  const mainPath = trees.find((tree) => tree.isMain)?.path;
  return trees.filter(
    (tree) =>
      !tree.isMain &&
      !tree.locked &&
      !tree.missing &&
      !tree.prunable &&
      agentMade(tree, mainPath, now) &&
      tree.dirty === false &&
      tree.merged === true &&
      // Unknown (an older engine of this app) counts as in use.
      tree.unarchivedSessionIds?.length === 0 &&
      !sessions.some(
        (session) =>
          !session.worktreeRemoved &&
          isEqualOrInside(sessionWorkCwd(session), tree.path),
      ),
  );
}

/**
 * How long an abandoned/failed orchestrator subagent worktree (`mc/orch-*`) not owned
 * by any active/paused orchestration run may sit idle before global auto-cleanup prunes it.
 */
export const STALE_ORCH_WORKTREE_IDLE_MS = 30 * 60_000;

/** Whether `tree` is an orchestrator subagent worktree (`mc/orch-*` branch or `/.incord/worktrees/mc-orch-` path). */
export function isOrchestrationWorktree(tree: Pick<Worktree, "path" | "branch" | "isMain">): boolean {
  if (tree.isMain) return false;
  if (tree.branch?.startsWith("mc/orch-")) return true;
  return pathKey(tree.path).includes("/.incord/worktrees/mc-orch-");
}

/**
 * Stale/failed orchestrator subagent worktrees (`mc-orch-*`) across any project that are NOT
 * owned by any active/paused orchestration run and have no busy session working inside them.
 * Used by the global sweep in `useWorktreeRemoval.ts` so failed or orphaned subagent worktrees
 * never pile up on any project.
 */
export function staleOrchestrationWorktrees(
  trees: readonly Worktree[],
  sessions: readonly Pick<Session, "cwd" | "worktreeCwd" | "worktreeRemoved" | "busy">[],
  activeOrchestrationPaths: ReadonlySet<string>,
  now: number = Date.now(),
): Worktree[] {
  return trees.filter((tree) => {
    if (!isOrchestrationWorktree(tree) || tree.locked) return false;
    const key = pathKey(tree.path);
    if (activeOrchestrationPaths.has(key)) return false;
    const hasBusySession = sessions.some(
      (session) =>
        session.busy &&
        !session.worktreeRemoved &&
        isEqualOrInside(sessionWorkCwd(session), tree.path),
    );
    if (hasBusySession) return false;
    if (tree.missing || tree.prunable || tree.dirty === false) return true;
    return tree.lastActive !== undefined && now - tree.lastActive >= STALE_ORCH_WORKTREE_IDLE_MS;
  });
}

export async function removeWorktree(
  cwd: string,
  path: string,
  force = false,
  keepSessions = false,
) {
  const result = await invoke<{ sessionIds: string[]; projectCwd: string }>(
    "git_worktree_remove",
    { cwd, path, force, keepSessions },
  );
  notifyGitChanged();
  return result;
}

/**
 * Merge a worktree's branch into the branch the project's main checkout has
 * out. Its changes must be committed first; a conflicting merge is undone.
 * With `expectedHead`, a worktree that moved on since that commit is refused.
 * Resolves to the branch merged into.
 */
export async function mergeWorktree(cwd: string, path: string, expectedHead?: string) {
  const target = await invoke<string>("git_worktree_merge", { cwd, path, expectedHead });
  notifyGitChanged();
  return target;
}

/** Another worktree changing some of the same files right now. */
export type MergeOverlap = { path: string; branch: string | null; files: string[] };

/** The evidence for a merge, gathered without changing anything. */
export type MergeReview = {
  branch: string;
  target: string;
  /** The worktree's commit under review; the merge refuses any other. */
  head: string;
  /** Files a merge would stop on; empty when it merges cleanly. */
  conflicts: string[];
  changed: string[];
  overlaps: MergeOverlap[];
  stat: string;
  diff: string;
  diffTruncated: boolean;
};

/** A dry-run merge of a committed worktree, with what it changes and who else is changing it. */
export const reviewWorktreeMerge = (cwd: string, path: string) =>
  invoke<MergeReview>("git_worktree_merge_review", { cwd, path });

export async function removeOrchestrationWorktree(
  cwd: string,
  path: string,
) {
  const result = await invoke<{ sessionIds: string[]; projectCwd: string }>(
    "git_orchestration_worktree_remove",
    { cwd, path },
  );
  notifyGitChanged();
  return result;
}

export async function removeOrchestrationBranch(
  cwd: string,
  branch: string,
) {
  await invoke<void>("git_orchestration_branch_remove", { cwd, branch });
  notifyGitChanged();
}

/** Read-only preflight; final removal must still recheck for new blockers. */
export const checkWorktreeRemoval: RemoveWorktree = (cwd, path, force) =>
  invoke("git_worktree_check_remove", { cwd, path, force });

export function assertWorktreeFilesClosed(
  path: string,
  files: readonly FilePaneTab[],
) {
  if (
    files.some(
      (file) =>
        isEqualOrInside(file.cwd, path) ||
        (isFilesystemTab(file) && isEqualOrInside(file.path, path)),
    )
  ) {
    throw new Error(
      "Close the files and terminals open in this worktree first.",
    );
  }
}

export function worktreeSessionIds(
  tree: Worktree,
  sessions: readonly Pick<
    Session,
    "id" | "cwd" | "worktreeCwd" | "worktreeRemoved"
  >[],
) {
  const ids = new Set(tree.sessionIds);
  for (const session of sessions) {
    // Live sessions override their last saved context.
    ids.delete(session.id);
    if (
      !session.worktreeRemoved &&
      isEqualOrInside(session.worktreeCwd || session.cwd, tree.path)
    )
      ids.add(session.id);
  }
  return [...ids];
}

export const NO_BRANCH_LABEL = "No branch selected";

/** Keep the transcript and project identity while requiring a new working copy. */
export function detachSessionWorktree<T extends { cwd: string; worktreeCwd?: string }>(
  session: T,
  projectCwd: string,
  path: string,
) {
  return {
    ...session,
    cwd: isEqualOrInside(session.cwd, path) ? projectCwd : session.cwd,
    worktreeCwd: session.worktreeCwd || session.cwd,
    worktreeRemoved: true,
    branch: undefined,
    providerSessionId: undefined,
    context: undefined,
    pendingSwitch: undefined,
    pendingQuestion: undefined,
    busy: false,
    queueStatus: "paused" as const,
  };
}

/** The plain fact a session moved off a deleted working copy is told with its memory handoff. */
export function worktreeMovedNote(path: string): string {
  return `The previous working copy was deleted. This session's work now continues in ${path}. Recheck the files there before making changes.`;
}

/** Existing working copies stay bound; removed ones can be replaced in place. */
export function sessionInWorktree(session: Session, tree: Worktree): Session {
  if (
    !session.worktreeRemoved &&
    pathKey(sessionWorkCwd(session)) === pathKey(tree.path)
  )
    return session;
  const target =
    session.worktreeRemoved && !isBlankSession(session)
      ? // The new agent reads the project's handoff from memory on its first
        // turn (`memoryHandoff.ts` freshThreadHandoff, App.tsx submit path);
        // this line is the one fact Watchman adds, not a brief (the owner,
        // 2026-10-24: "ONE system").
        appendReadyHandoff(
          session,
          session.harness,
          session.harness,
          worktreeMovedNote(tree.path),
        )
      : isBlankSession(session)
        ? session
        : {
            ...newSession(
              session.harness,
              session.cwd,
              session.model,
              session.runtimeMode,
              session.modelSettings,
            ),
            providerAccountId: session.providerAccountId,
          };
  return {
    ...target,
    worktreeRemoved: undefined,
    worktreeCwd:
      pathKey(tree.path) === pathKey(session.cwd) ? undefined : tree.path,
    branch: tree.branch ?? undefined,
    providerSessionId: undefined,
    context: undefined,
    pendingSwitch: undefined,
  };
}

export type RemoveWorktree = (
  cwd: string,
  path: string,
  force: boolean,
  keepSessions?: boolean,
) => Promise<void | { sessionIds: string[]; projectCwd: string }>;
