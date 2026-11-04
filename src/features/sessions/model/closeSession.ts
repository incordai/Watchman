import { pathKey } from "../../../shared/lib/paths";
import { worktreeSessionIds, type MergeReview, type Worktree } from "../../source-control/model/worktrees";
import type { Session } from "./session";

/*
 * THE X ON A SESSION CARD (the owner, 2026-11-04). It closes a chat: the chat
 * leaves Watchman through the one removal every delete uses
 * (`sessionRemoval.ts`, wired by `useHistorySessionActions.ts`
 * onCloseHistorySession). Memory is NEVER written or deleted by it, because a
 * new session reads the old one's work from memory. Claude's own transcript is
 * not touched either.
 *
 * THE ORDER IS FIXED, and every step before the last can stop the close with
 * nothing removed (the chat and its worktree stay, the owner is told why, and
 * pressing X again retries):
 *   1. ask first, only when the agent is working (it will be stopped first)
 *   2. stop the agent, if it is working
 *   3. memory confirms the chat is saved (`MemorySaved`, `sessionSaver.ts`);
 *      no answer, an error or a timeout is "not saved", and there is NO
 *      override anywhere. A Claude chat on the default account is saved by
 *      memory reading Claude's own file, so its answer is yes with no call
 *   4. the worktree is merged into the project's branch and cleared
 *      (`settleWorktree`), or the close stops with the reason
 *   5. the chat is removed from Watchman
 *
 * `closeConfirmation` is the one place that decides when the popup shows.
 */

/** What the owner is told before a close goes ahead; `null` from `closeConfirmation` means no popup. */
export type CloseConfirmation = {
  title: string;
  /** The agent is working and will be stopped first. */
  agentWorking: boolean;
};

/** WHEN THE X MUST ASK FIRST. Change this and only this to make X ask more or less. */
export function closeConfirmation(facts: { title: string; agentWorking: boolean }): CloseConfirmation | null {
  return facts.agentWorking ? { title: facts.title, agentWorking: true } : null;
}

/** Memory's answer to "is this chat saved?": yes, or why not, in words the owner can read. */
export type MemorySaved = { saved: true } | { saved: false; reason: string };

/** Where a close is, for the card: waiting on memory, or past that and working through the rest. */
export type CloseStage = "saving" | "closing";

export type CloseTarget = {
  id: string;
  title: string;
  /** The project's folder (the main checkout), where the chat is filed. */
  cwd: string;
  worktreeCwd?: string;
  worktreeRemoved?: boolean;
  /** The agent is working now. */
  busy: boolean;
};

export type CloseOutcome =
  /** The chat was removed from Watchman. */
  | { kind: "closed" }
  /** Nothing changed: the owner chose Keep, or the removal was declined. */
  | { kind: "kept" }
  /** Nothing was removed and the owner is told why; the chat and its worktree stay. */
  | { kind: "blocked"; reason: string };

export type CloseDeps = {
  /** The sessions open now, for who else uses the worktree. */
  openSessions: () => readonly Pick<Session, "id" | "cwd" | "worktreeCwd" | "worktreeRemoved">[];
  /** Shows the popup; resolves true for the owner's go-ahead, false for Keep. */
  confirm: (confirmation: CloseConfirmation) => Promise<boolean>;
  /** Stops the chat's agent and anything it started. */
  stopAgent: (sessionId: string) => Promise<unknown>;
  /** Asks memory whether the chat is saved. A throw counts as "not saved". */
  saved: (sessionId: string) => Promise<MemorySaved>;
  /** Tells the card where the close is. */
  stage?: (stage: CloseStage) => void;
  worktrees: {
    list: (cwd: string) => Promise<{ worktrees: Worktree[] }>;
    /** Changes nothing: what a merge would do. */
    review: (project: string, path: string) => Promise<MergeReview>;
    merge: (project: string, path: string, expectedHead: string) => Promise<unknown>;
    /** Changes nothing: throws when the worktree could not be removed now (uncommitted work, open files, terminals). */
    checkRemoval: (project: string, path: string) => Promise<void>;
    /** Never forced. */
    remove: (project: string, path: string) => Promise<void>;
  };
  /** The existing removal; resolves false when it did not remove the chat. */
  removeSession: (sessionId: string) => Promise<boolean>;
};

const STAYS = "The chat and its worktree were kept. Press X again to retry.";

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function blocked(reason: string): CloseOutcome {
  return { kind: "blocked", reason: `${reason}\n\n${STAYS}` };
}

/**
 * Bring the chat's worktree into the project and clear it, or say why not.
 * Returns a blocked outcome to stop the close, or `null` to go on. A worktree
 * other chats use is left as it is; one the chat alone used is merged
 * (changes committed already, no conflicts) and removed, never forced.
 */
async function settleWorktree(target: CloseTarget, worktreePath: string, deps: CloseDeps): Promise<CloseOutcome | null> {
  const listed = await deps.worktrees.list(target.cwd);
  const tree = listed.worktrees.find((entry) => pathKey(entry.path) === pathKey(worktreePath));
  // Gone already, or the project's own folder: there is nothing to merge or clear.
  if (!tree || tree.isMain || tree.missing || tree.prunable) return null;
  const others = worktreeSessionIds(tree, deps.openSessions()).filter((id) => id !== target.id);
  if (others.length) return null;
  if (tree.locked) return blocked("This worktree is locked in Git. Unlock it first.");
  if (!tree.branch) return blocked("This worktree has no branch to merge. Create a branch for it first.");
  if (tree.dirty) {
    return blocked(
      `This worktree has uncommitted changes (${tree.branch}). Commit or discard them first; closing never discards work.`,
    );
  }
  const project = listed.worktrees.find((entry) => entry.isMain)?.path ?? target.cwd;
  // Before anything is merged: files open in the worktree, terminals in it, or
  // changes made since the list would stop the removal, and a merge with no
  // removal after it is a half-done close.
  try {
    await deps.worktrees.checkRemoval(project, tree.path);
  } catch (error) {
    return blocked(`The worktree cannot be cleared yet: ${reasonOf(error)}`);
  }
  let review: MergeReview;
  try {
    review = await deps.worktrees.review(project, tree.path);
  } catch (error) {
    return blocked(`The worktree could not be reviewed for merging: ${reasonOf(error)}`);
  }
  if (review.conflicts.length) {
    return blocked(
      `${review.branch} and ${review.target} both changed ${review.conflicts.join(", ")}. Nothing was merged; bring ${review.target} into the worktree and resolve it there first.`,
    );
  }
  let merged = false;
  try {
    if (review.changed.length) {
      await deps.worktrees.merge(project, tree.path, review.head);
      merged = true;
    }
    await deps.worktrees.remove(project, tree.path);
  } catch (error) {
    return blocked(
      merged
        ? `The work was merged into ${review.target}, but the worktree could not be removed: ${reasonOf(error)}`
        : `The worktree could not be merged into ${review.target}: ${reasonOf(error)}`,
    );
  }
  return null;
}

/** Memory's answer, with a failure of the asking itself counted as "not saved". */
async function askMemory(sessionId: string, deps: CloseDeps): Promise<MemorySaved> {
  try {
    return await deps.saved(sessionId);
  } catch (error) {
    return { saved: false, reason: reasonOf(error) };
  }
}

/**
 * Close one chat, in the fixed order above. Every step before the removal can
 * stop the close with nothing deleted.
 */
export async function closeSession(target: CloseTarget, deps: CloseDeps): Promise<CloseOutcome> {
  const confirmation = closeConfirmation({ title: target.title, agentWorking: target.busy });
  if (confirmation && !(await deps.confirm(confirmation))) return { kind: "kept" };

  // A running agent could still be saving turns, or writing into its worktree.
  if (target.busy) {
    try {
      await deps.stopAgent(target.id);
    } catch (error) {
      return blocked(`The agent could not be stopped: ${reasonOf(error)}`);
    }
  }

  deps.stage?.("saving");
  const memory = await askMemory(target.id, deps);
  if (!memory.saved) {
    return blocked(`Memory has not confirmed that this chat is saved, so it was not closed. ${memory.reason}`);
  }

  deps.stage?.("closing");
  const worktreePath = target.worktreeRemoved ? undefined : target.worktreeCwd;
  if (worktreePath) {
    try {
      const stopped = await settleWorktree(target, worktreePath, deps);
      if (stopped) return stopped;
    } catch (error) {
      return blocked(`The worktree could not be checked: ${reasonOf(error)}`);
    }
  }

  return (await deps.removeSession(target.id)) ? { kind: "closed" } : { kind: "kept" };
}
