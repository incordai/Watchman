import { invoke } from "@tauri-apps/api/core";
import { appendReadyHandoff, buildDeterministicHandoff } from "../../sessions/model/handoff";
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
  /** Its commit is already in the main checkout's branch. Absent for the main checkout or when Git could not tell. */
  merged?: boolean;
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
      `${tree.includeError}. Files listed in .worktreeinclude (like .env) were not copied into ${tree.path}.`,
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

export async function renameWorktreeBranch(
  cwd: string,
  path: string,
  branch: string,
) {
  const tree = await invoke<Worktree>("git_worktree_rename_branch", {
    cwd,
    path,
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
 * The worktrees Watchman made for an agent that can go with nothing lost: no
 * uncommitted change, its commit already in the main checkout's branch, and
 * no conversation working there except archived ones — counting saved
 * conversations that are not open in a tab, which can be reopened at any
 * time. Worktrees the user made by hand and the Orchestrator's own (it
 * removes those itself) are never picked, nor any Git could not vouch for.
 */
export function finishedAgentWorktrees(
  trees: readonly Worktree[],
  sessions: readonly Pick<Session, "cwd" | "worktreeCwd" | "worktreeRemoved">[],
): Worktree[] {
  return trees.filter(
    (tree) =>
      !tree.isMain &&
      !tree.locked &&
      !tree.missing &&
      !tree.prunable &&
      !!tree.branch?.startsWith("mc/") &&
      !tree.branch.startsWith("mc/orch-") &&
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

/** Existing working copies stay bound; removed ones can be replaced in place. */
export function sessionInWorktree(session: Session, tree: Worktree): Session {
  if (
    !session.worktreeRemoved &&
    pathKey(sessionWorkCwd(session)) === pathKey(tree.path)
  )
    return session;
  const target =
    session.worktreeRemoved && !isBlankSession(session)
      ? appendReadyHandoff(
          session,
          session.harness,
          session.harness,
          `The previous working copy was deleted. Continue this conversation in ${tree.path}. Recheck the files before making changes.\n\n${buildDeterministicHandoff(session)}`,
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
