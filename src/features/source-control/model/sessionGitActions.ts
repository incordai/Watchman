// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { isEditTool } from "../../../integrations/harness/core/preview";
import type { GitDiffIndex } from "../../../platform/tauri/fs";
import { isEqualOrInside, joinPath, pathKey } from "../../../shared/lib/paths";
import type { Block } from "../../sessions/model/session";

/*
 * THE COMMIT PILL (`CommitPill.tsx`, above a session's composer): while an
 * idle session has files it edited that are still uncommitted, one click asks
 * the session's own agent to stage or commit exactly what it changed, leaving
 * other agents' and the owner's work alone. The agent, not Watchman's edit
 * log, decides which hunks are its own. Once a step lands the pill moves on:
 * staged work offers Commit, and a commit this session made that is not on
 * the remote yet offers Push. The transcript shows the short message
 * (`gitActionMessage`); the agent receives the full prompt (`gitActionPrompt`).
 */

export type GitAction = "stage" | "commit" | "commit-push" | "push";

/** The pill's menu, in order. Push is only ever the follow-up to a commit. */
export const GIT_MENU_ACTIONS: readonly GitAction[] = ["stage", "commit", "commit-push"];

const LABEL: Record<GitAction, string> = {
  stage: "Stage",
  commit: "Commit",
  "commit-push": "Commit & push",
  push: "Push",
};

const DESCRIPTION: Record<GitAction, string> = {
  stage: "Stage only this session's changes",
  commit: "Stage and commit with a written message",
  "commit-push": "Commit, then push the branch",
  push: "Push this session's commits",
};

const MESSAGE: Record<GitAction, string> = {
  stage: "Stage your changes",
  commit: "Commit your changes",
  "commit-push": "Commit and push your changes",
  push: "Push your commits",
};

/** Called by `CommitPill.tsx`; calls nothing. */
export function gitActionLabel(action: GitAction): string {
  return LABEL[action];
}

/** Called by `CommitPill.tsx` (the menu); calls nothing. */
export function gitActionDescription(action: GitAction): string {
  return DESCRIPTION[action];
}

/** What the transcript shows for the turn. Called by `CommitPill.tsx` and `gitActionFromMessage`; calls nothing. */
export function gitActionMessage(action: GitAction): string {
  return MESSAGE[action];
}

/**
 * The action a sent pill message asked for, read back from the transcript.
 * Called by `sessionCommitted`; calls nothing.
 */
export function gitActionFromMessage(text: string): GitAction | null {
  const wanted = text.trim();
  return (Object.keys(MESSAGE) as GitAction[]).find((action) => MESSAGE[action] === wanted) ?? null;
}

/**
 * What the agent receives for `action`: the task, the rules that keep other
 * people's changes out of it, and what to report. `paths` are the files the
 * transcript shows this session editing, a starting point for the agent to
 * check against `git status`. Called by `CommitPill.tsx`; calls nothing.
 */
export function gitActionPrompt(action: GitAction, paths: readonly string[]): string {
  if (action === "push") {
    return [
      "Push the current branch with git.",
      "Do not stage, commit, amend or change anything else. Use `git push`, or `git push -u origin <branch>` when the branch has no upstream. Never force-push. If the push is rejected, stop and report it; do not pull, rebase or merge.",
      "Finish with a short reply saying where it was pushed.",
    ].join("\n\n");
  }
  const task =
    action === "stage"
      ? "Stage the changes you made in this session with git. Do not commit."
      : action === "commit"
        ? "Commit the changes you made in this session with git."
        : "Commit the changes you made in this session with git, then push the branch.";
  const rules = [
    "Work out which files you created, edited, renamed or deleted in this session from this conversation, then check them against `git status` and `git diff`.",
    "Name every path explicitly. Never use `git add .`, `git add -A`, `git add -u`, `git commit -a` or any other repository-wide form.",
    "If a file also holds changes that are not yours, take only your own hunks when you can separate them reliably (for example with `git apply --cached`). Otherwise leave that file out and say why.",
    "Leave everything else as it is: do not unstage, stash, reset, check out, or discard any other change.",
  ];
  if (action !== "stage") {
    rules.push(
      'Commit only your paths, listing them explicitly (`git commit -m "…" -- <paths>`), so anything someone else staged stays out of the commit. If you staged partial hunks, check that `git diff --cached` holds nothing but your changes and commit the index instead.',
      "Write the message from what you did and why: a short summary line, then a body only if the change needs explaining. Follow the style of `git log`.",
      "Do not amend, and do not skip hooks. If a hook fails because of your change, fix it and retry; otherwise stop and report the failure.",
    );
  }
  rules.push(
    action === "commit-push"
      ? "Then push the current branch (`git push`, or `git push -u origin <branch>` when it has no upstream). Never force-push. If the push is rejected, stop and report it; do not pull, rebase or merge."
      : "Do not push.",
  );
  const report =
    action === "stage"
      ? "the output of `git diff --cached --stat`"
      : action === "commit"
        ? "the commit's short hash and summary line, and the files it includes"
        : "the commit's short hash and summary line, the files it includes, and where it was pushed";
  const seen = paths.length
    ? `\n\nWatchman saw you edit these files in this session (check them, and add any it missed):\n${paths.map((path) => `- ${path}`).join("\n")}`
    : "";
  return `${task}\n\nOther agents and the owner may be working in this same checkout, so the working tree can hold changes that are not yours. Include only what you changed:\n\n${rules.map((rule) => `- ${rule}`).join("\n")}${seen}\n\nIf you changed nothing in this session, say so and stop. Otherwise finish with a short reply listing ${report}, plus any changes you deliberately left out.`;
}

/**
 * Every file the session's agent edited, wrote, moved or deleted, as the
 * transcript's tool rows show it, made absolute against `cwd` and listed
 * once. Called by `useSessionGitActions.ts`; calls `isEditTool` and `joinPath`.
 */
export function sessionEditedPaths(blocks: readonly Block[], cwd: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const block of blocks) {
    const tool = block.tool;
    if (block.role !== "tool" || !tool || !isEditTool(tool.kind, tool.title, tool.preview)) continue;
    if (tool.status === "failed" || tool.status === "error") continue;
    const raw = tool.preview?.path?.trim();
    if (!raw) continue;
    const absolute = isAbsolute(raw) ? raw : joinPath(cwd, raw);
    const key = pathKey(absolute);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(absolute);
  }
  return out;
}

function isAbsolute(path: string): boolean {
  return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
}

/**
 * Whether the session sent a Commit (or Commit & push) through the pill; a
 * later commit that is not on the remote yet then offers Push. Called by
 * `useSessionGitActions.ts`; calls `gitActionFromMessage`.
 */
export function sessionCommitted(blocks: readonly Block[]): boolean {
  return blocks.some((block) => {
    if (block.role !== "user") return false;
    const action = gitActionFromMessage(block.text);
    return action === "commit" || action === "commit-push";
  });
}

export type SessionGitState = {
  /** Session-edited files with changes not staged yet (untracked included). */
  unstaged: boolean;
  /** Session-edited files with staged changes. */
  staged: boolean;
  /** This session committed and HEAD is not on any remote yet. */
  unpushed: boolean;
};

export const CLEAN_GIT_STATE: SessionGitState = { unstaged: false, staged: false, unpushed: false };

/**
 * Where the session's own work stands in the working copy's `git status`
 * (`gitDiffIndex`): only files it edited count, so other agents' changes
 * never raise the pill. Called by `useSessionGitActions.ts`; calls
 * `pathKey` and `isEqualOrInside`.
 */
export function sessionGitState(
  index: Pick<GitDiffIndex, "files" | "remote" | "headPushed" | "head">,
  edited: readonly string[],
  cwd: string,
  committed: boolean,
): SessionGitState {
  const mine = new Set(edited.filter((path) => isEqualOrInside(path, cwd)).map(pathKey));
  let unstaged = false;
  let staged = false;
  for (const file of index.files) {
    const key = pathKey(file.path || joinPath(cwd, file.relative));
    if (!mine.has(key)) continue;
    unstaged ||= file.unstaged;
    staged ||= file.staged;
  }
  const unpushed = committed && !!index.head && !!index.remote && !index.headPushed;
  return { unstaged, staged, unpushed };
}

/**
 * The next steps for the session's work, the pill's default first:
 * unstaged work offers every menu action, staged work skips Stage, and a
 * committed but unpushed session offers only Push. `last` is the action the
 * owner picked last time, when it still applies. Called by `CommitPill.tsx`;
 * calls nothing.
 */
export function gitOffers(state: SessionGitState, last: GitAction): GitAction[] {
  let offers: GitAction[];
  if (state.unstaged) offers = [...GIT_MENU_ACTIONS];
  else if (state.staged) offers = ["commit", "commit-push"];
  else if (state.unpushed) return ["push"];
  else return [];
  const current = offers.includes(last) ? last : "commit";
  return [current, ...offers.filter((action) => action !== current)];
}

const LAST_ACTION_KEY = "watchman.gitAction";

/** The pill's habit: the menu action picked last, across sessions. Called by `CommitPill.tsx`; calls nothing. */
export function loadLastGitAction(): GitAction {
  try {
    const raw = localStorage.getItem(LAST_ACTION_KEY);
    return raw === "stage" || raw === "commit" || raw === "commit-push" ? raw : "commit";
  } catch {
    return "commit";
  }
}

/** Remembers a menu pick; Push is a follow-up, never the habit. Called by `CommitPill.tsx`; calls nothing. */
export function saveLastGitAction(action: GitAction): void {
  if (action === "push") return;
  try {
    localStorage.setItem(LAST_ACTION_KEY, action);
  } catch {
    // private mode / quota
  }
}
