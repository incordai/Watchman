// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { pathKey } from "../../../shared/lib/paths";
import { agentMade, worktreeSessionIds, type MergeReview, type Worktree } from "../../source-control/model/worktrees";
import type { Session } from "./session";

/*
 * THE X ON A SESSION CARD (the owner, 2026-11-04). It removes a chat from
 * Watchman, and ONLY from Watchman: the chat row, its pasted files and generated
 * images (the existing removal, `sessionRemoval.ts`), plus its worktree, merged
 * first. Nothing in Incord memory or in Claude's files is written or deleted.
 *
 * WHEN IT SHOWS: only on a chat that is cold (`isCold`: nothing running, nothing
 * queued, quiet for `COLD_SESSION_MS`) and that memory has saved everything of
 * (`SavedState`, asked through `savedState.ts`). Otherwise it is not drawn at
 * all: not while it is checked, not when the check failed or timed out
 * (`SidebarSessionCard.tsx`, `closeEligibility.ts`).
 *
 * WHAT A PRESS DOES (`closeSession`):
 *   1. look again: still cold, memory still says saved, the worktree reviewed
 *   2. ask, always, with real numbers: what leaves Watchman, what stays saved
 *   3. on Remove, look again; if anything changed, remove nothing and say so
 *   4. merge and clear the worktree, then remove the chat
 */

/** A chat is cold when nothing has happened in it for this long. */
export const COLD_SESSION_MS = 60 * 60 * 1000;

/** Nothing running, nothing waiting on an answer, nothing queued, and no activity for `COLD_SESSION_MS`. */
export function isCold(facts: {
  busy: boolean;
  needsApproval: boolean;
  queued: boolean;
  /** When the chat last changed (ms); unknown counts as not cold. */
  updatedAt: number | undefined;
  now: number;
}): boolean {
  if (facts.busy || facts.needsApproval || facts.queued) return false;
  if (typeof facts.updatedAt !== "number") return false;
  return facts.now - facts.updatedAt >= COLD_SESSION_MS;
}

export type ClaudeFile = "present" | "cleaned" | "missing";

/** What memory says about a chat: saved with what it holds, or why not, in words the owner can read. */
export type SavedState =
  // A field the engine leaves out is not applicable to the chat (a chat kept from Watchman's own
  // log has no Claude file), never a reason to call it unsaved.
  | { saved: true; messages?: number; toolRecords?: number; claudeFile?: ClaudeFile }
  | { saved: false; reason: string };

/** What leaves Watchman, counted from the chat itself. */
export type RemovalCounts = {
  messages: number;
  toolResults: number;
  pastedFiles: number;
  generatedImages: number;
};

export function removalCounts(session: Pick<Session, "blocks">): RemovalCounts {
  const counts: RemovalCounts = { messages: 0, toolResults: 0, pastedFiles: 0, generatedImages: 0 };
  for (const block of session.blocks) {
    if (block.role === "user" || block.role === "assistant") counts.messages += 1;
    else if (block.role === "tool") counts.toolResults += 1;
    else if (block.role === "image") counts.generatedImages += 1;
    counts.pastedFiles += block.attachments?.length ?? 0;
  }
  return counts;
}

/** The chat as the X sees it right now. */
export type Inspection =
  | {
      kind: "ready";
      saved: Extract<SavedState, { saved: true }>;
      removal: RemovalCounts;
      /** The chat's folders as they are NOW (read from the live chat, never from what was captured at the click). */
      target: Pick<CloseTarget, "cwd" | "worktreeCwd" | "worktreeRemoved">;
    }
  | { kind: "blocked"; reason: string };

/** What happens to the chat's worktree. */
export type WorktreePlan =
  /** No worktree, or it is gone already. */
  | { kind: "none" }
  /** It stays and only the chat goes: other chats use it, or it is not one an agent made (a worktree made by hand is never merged or deleted by an X). */
  | { kind: "leave"; why: "shared" | "hand-made" }
  /** Merged into `target`, the branch the main checkout has out, then cleared. */
  | { kind: "clear"; branch: string; target: string; project: string; path: string; head: string; changed: number }
  /** Not safe to touch; the reason is shown before the button. */
  | { kind: "blocked"; reason: string };

/** What the owner reads before pressing Remove. */
export type CloseConfirmation = {
  title: string;
  removal: RemovalCounts;
  stays: { messages?: number; toolRecords?: number; claudeFile?: ClaudeFile };
  worktree: WorktreePlan;
};

export type CloseTarget = {
  id: string;
  title: string;
  /** The project's folder (the main checkout), where the chat is filed. */
  cwd: string;
  worktreeCwd?: string;
  worktreeRemoved?: boolean;
};

export type CloseOutcome =
  /** The chat was removed from Watchman. */
  | { kind: "closed" }
  /** Nothing changed: the owner chose Keep, or the removal was declined. */
  | { kind: "kept" }
  /** Nothing was removed and the owner is told why; the chat and its worktree stay. */
  | { kind: "blocked"; reason: string };

/** Where a running close is, for the card. */
export type CloseStage = "closing";

export type CloseDeps = {
  /** The sessions open now, for who else uses the worktree. */
  openSessions: () => readonly Pick<Session, "id" | "cwd" | "worktreeCwd" | "worktreeRemoved">[];
  /** The chat's state right now: cold and saved, or why it cannot be closed. Never throws. */
  inspect: (sessionId: string) => Promise<Inspection>;
  /** Shows the popup; resolves true for Remove, false for Keep. */
  confirm: (confirmation: CloseConfirmation) => Promise<boolean>;
  /** Tells the card where the close is. */
  stage?: (stage: CloseStage) => void;
  worktrees: {
    list: (cwd: string) => Promise<{ worktrees: Worktree[] }>;
    /** Changes nothing: what a merge would do. */
    review: (project: string, path: string) => Promise<MergeReview>;
    merge: (project: string, path: string, expectedHead: string) => Promise<unknown>;
    /** Changes nothing: throws when the worktree could not be removed now (open files, terminals, uncommitted work). */
    checkRemoval: (project: string, path: string) => Promise<void>;
    /** Never forced. */
    remove: (project: string, path: string) => Promise<void>;
  };
  /** The existing removal; resolves false when it did not remove the chat. */
  removeSession: (sessionId: string) => Promise<boolean>;
};

const STAYS = "Nothing was removed. The chat and its worktree were kept.";

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function blocked(reason: string): CloseOutcome {
  return { kind: "blocked", reason: `${reason}\n\n${STAYS}` };
}

/**
 * What would happen to the chat's worktree, changing nothing. A worktree other
 * chats use stays; one this chat alone used is merged into the main checkout's
 * branch, the target the owner is shown, and cleared, never forced.
 */
export async function planWorktree(target: CloseTarget, deps: CloseDeps): Promise<WorktreePlan> {
  const worktreePath = target.worktreeRemoved ? undefined : target.worktreeCwd;
  if (!worktreePath) return { kind: "none" };
  try {
    const listed = await deps.worktrees.list(target.cwd);
    const tree = listed.worktrees.find((entry) => pathKey(entry.path) === pathKey(worktreePath));
    // Gone already, or the project's own folder: there is nothing to merge or clear.
    if (!tree || tree.isMain || tree.missing || tree.prunable) return { kind: "none" };
    if (worktreeSessionIds(tree, deps.openSessions()).some((id) => id !== target.id)) return { kind: "leave", why: "shared" };
    const main = listed.worktrees.find((entry) => entry.isMain);
    // Only a worktree an agent made is merged and cleared; one made by hand may be long-lived.
    if (!agentMade(tree, main?.path, Date.now())) return { kind: "leave", why: "hand-made" };
    if (tree.locked) return { kind: "blocked", reason: "This worktree is locked in Git. Unlock it first." };
    if (!tree.branch) {
      return { kind: "blocked", reason: "This worktree has no branch to merge. Create a branch for it first." };
    }
    if (tree.dirty) {
      return {
        kind: "blocked",
        reason: `This worktree has uncommitted changes (${tree.branch}). Commit or discard them first; removing a chat never discards work.`,
      };
    }
    if (!main?.branch) {
      return { kind: "blocked", reason: "The project's main checkout has no branch checked out to merge into." };
    }
    const project = main.path;
    // Files open in the worktree, terminals in it, or changes since the list
    // would stop the removal, and a merge with no removal after it is half done.
    try {
      await deps.worktrees.checkRemoval(project, tree.path);
    } catch (error) {
      return { kind: "blocked", reason: `The worktree cannot be cleared yet: ${reasonOf(error)}` };
    }
    const review = await deps.worktrees.review(project, tree.path);
    if (review.conflicts.length) {
      return {
        kind: "blocked",
        reason: `${review.branch} and ${review.target} both changed ${review.conflicts.join(", ")}. Nothing would be merged; bring ${review.target} into the worktree and resolve it there first.`,
      };
    }
    return {
      kind: "clear",
      branch: tree.branch,
      target: review.target,
      project,
      path: tree.path,
      head: review.head,
      changed: review.changed.length,
    };
  } catch (error) {
    return { kind: "blocked", reason: `The worktree could not be checked: ${reasonOf(error)}` };
  }
}

/** Merge (when there is something to bring in) and clear the worktree the plan names. */
async function clearWorktree(
  plan: Extract<WorktreePlan, { kind: "clear" }>,
  targetId: string,
  deps: CloseDeps,
): Promise<CloseOutcome | null> {
  let merged = false;
  try {
    if (plan.changed) {
      await deps.worktrees.merge(plan.project, plan.path, plan.head);
      merged = true;
    }
    // The removal detaches every chat still using the worktree: a chat opened
    // into it during the merge would lose it, so look at who uses it now.
    const listed = await deps.worktrees.list(plan.project);
    const tree = listed.worktrees.find((entry) => pathKey(entry.path) === pathKey(plan.path));
    if (tree && worktreeSessionIds(tree, deps.openSessions()).some((id) => id !== targetId)) {
      return blocked(
        `${merged ? `The work was merged into ${plan.target}, but another` : "Another"} chat started using this worktree meanwhile, so it was kept.`,
      );
    }
    await deps.worktrees.remove(plan.project, plan.path);
  } catch (error) {
    return blocked(
      merged
        ? `The work was merged into ${plan.target}, but the worktree could not be removed: ${reasonOf(error)}`
        : `The worktree could not be merged into ${plan.target}: ${reasonOf(error)}`,
    );
  }
  return null;
}

/** Whether the second look agrees with what the owner was shown. */
function changedSince(shown: WorktreePlan, now: WorktreePlan): string | null {
  if (now.kind === "blocked") return now.reason;
  if (shown.kind !== now.kind) return "The chat's worktree changed while you were deciding.";
  if (shown.kind === "clear" && now.kind === "clear") {
    if (shown.target !== now.target) {
      return `The main checkout moved from ${shown.target} to ${now.target} while you were deciding. You were shown ${shown.target}.`;
    }
    if (shown.branch !== now.branch || shown.path !== now.path) return "The chat's worktree changed while you were deciding.";
  }
  return null;
}

/**
 * Close one chat. Every step before the removal can stop the close with
 * nothing removed; the chat and its worktree stay and the owner is told why.
 */
export async function closeSession(target: CloseTarget, deps: CloseDeps): Promise<CloseOutcome> {
  const first = await deps.inspect(target.id);
  if (first.kind === "blocked") return blocked(first.reason);
  const shown = await planWorktree({ ...target, ...first.target }, deps);
  const asked = await deps.confirm({
    title: target.title,
    removal: first.removal,
    stays: { messages: first.saved.messages, toolRecords: first.saved.toolRecords, claudeFile: first.saved.claudeFile },
    worktree: shown,
  });
  if (!asked) return { kind: "kept" };
  if (shown.kind === "blocked") return blocked(shown.reason);

  deps.stage?.("closing");
  // Look again: the chat may have woken, or memory or the worktree changed, since the popup.
  const second = await deps.inspect(target.id);
  if (second.kind === "blocked") return blocked(second.reason);
  const now = await planWorktree({ ...target, ...second.target }, deps);
  const changed = changedSince(shown, now);
  if (changed) return blocked(changed);
  let cleared = false;
  if (now.kind === "clear") {
    const failed = await clearWorktree(now, target.id, deps);
    if (failed) return failed;
    cleared = true;
  }
  // A prompt sent during the merge adds blocks that would go with the chat and
  // were never saved: look once more, immediately before removing.
  const last = await deps.inspect(target.id);
  if (last.kind === "blocked") {
    const reason = `The chat changed meanwhile and was kept: ${last.reason}`;
    return cleared
      ? { kind: "blocked", reason: `The worktree was merged and cleared. ${reason}` }
      : blocked(reason);
  }
  if (await deps.removeSession(target.id)) return { kind: "closed" };
  return cleared
    ? { kind: "blocked", reason: "The worktree was merged and cleared, but the chat could not be removed and stays in Watchman." }
    : { kind: "kept" };
}
