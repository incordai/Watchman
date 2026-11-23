// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { ENGINE_API } from "../../../config/engineApi";
import { isWebClient } from "../../../platform/web/mode";
import { engineJson, list, record } from "../../memory/model/memoryEngine";
import { reportError, reportInfo } from "../../notifications/model/errorNotices";
import { looksLikeProject, onProjectRemembered } from "./recents";

/*
 * EVERY PROJECT IS A GIT REPOSITORY WITH A FIRST COMMIT, MADE BY WATCHMAN (the owner, 2026-11-22). A Mac project had a `.git`
 * and no commit, and an orchestration's worker failed after Go with "This repository has no commit yet". Now whenever a folder
 * becomes a project (added, opened, a copy of a folder from anywhere: `recents.ts` `onProjectRemembered`) and before an
 * orchestration's Go, Watchman makes sure it is a repository with a commit, by itself:
 *   - no `.git`: `git init -b main`, a default `.gitignore` when there is none, a first commit;
 *   - a `.git` with no commit: the first commit;
 *   - a folder inside another repository: left to that repository, nothing is made;
 *   - a folder that already has a commit: left exactly as it is.
 * The first commit is SAFE: very large files are left out and named, and the engine's own secret scan (the one every agent's
 * commit meets) reads what is staged first; a secret refuses the commit, undoes the staging and tells the owner which file in
 * plain words. The git work is `src-tauri/src/project_repo.rs`; the scan is `POST /v1/memory/guard/commit-scan`.
 */

/** What `project_repo_prepare` answers (`project_repo.rs` `Prepared`). */
export type Prepared = {
  state: "ready" | "insideRepo" | "holdsRepositories" | "staged" | "notAFolder";
  initialised: boolean;
  gitignoreAdded: boolean;
  keptOut: string[];
};

export type RepositoryOutcome =
  /** It already had a commit: nothing was touched. */
  | { state: "ready" }
  /** Not Watchman's to make a repository in: it is inside another one, holds other checkouts (a worktrees folder, a folder of
   * projects: `project_repo.rs` holds_checkouts), or is not a folder. */
  | { state: "left-alone"; why: "inside-repo" | "holds-repositories" | "not-a-folder" }
  | { state: "committed"; id: string; initialised: boolean; gitignoreAdded: boolean; keptOut: string[] }
  /** The engine's secret scan found a secret: no commit was made, the staging was undone. */
  | { state: "refused"; files: string[]; message: string }
  | { state: "failed"; message: string };

/** What the work is done with; tests give their own. */
export type RepositoryDeps = {
  prepare: (cwd: string) => Promise<Prepared>;
  commit: (cwd: string) => Promise<string>;
  unstage: (cwd: string) => Promise<void>;
  /** The staged files that hold a secret, by the engine's scan. Rejects when the scan could not run. */
  scan: (cwd: string) => Promise<string[]>;
};

const LIVE: RepositoryDeps = {
  prepare: (cwd) => invoke<Prepared>("project_repo_prepare", { cwd }),
  commit: (cwd) => invoke<string>("project_repo_commit", { cwd }),
  unstage: (cwd) => invoke<void>("project_repo_unstage", { cwd }),
  scan: async (cwd) => {
    const body = record(await engineJson(ENGINE_API.guard.commitScan, { json: { cwd } }));
    return list(body.files).filter((file): file is string => typeof file === "string");
  },
};

/** The most files named in a message. */
const NAMED = 5;

const failure = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));
const folderName = (cwd: string) => cwd.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || cwd;

/** What the owner reads when a secret stopped the first commit: which file, and what to do. */
export function secretMessage(cwd: string, files: readonly string[]): string {
  const shown = files.slice(0, NAMED).join(", ");
  const more = files.length > NAMED ? ` and ${files.length - NAMED} more` : "";
  return (
    `The first commit of ${folderName(cwd)} was not made: ${shown}${more} ${files.length === 1 ? "looks" : "look"} like ` +
    `${files.length === 1 ? "it holds" : "they hold"} a secret (a key, a password or a token). Take it out of the folder, or add ` +
    `the file to .gitignore, and open the project again.`
  );
}

/** What the owner reads when large files were left out. */
export function keptOutMessage(files: readonly string[]): string {
  const shown = files.slice(0, NAMED).join(", ");
  const more = files.length > NAMED ? ` and ${files.length - NAMED} more` : "";
  return `Files of 10 MB or more are not put in a first commit: ${shown}${more}. They stay in the folder, and are not in git.`;
}

/**
 * Makes `cwd` a repository with a commit, as the list above says, and answers what it did. Never throws: whatever goes wrong
 * is the answer (`failed`, `refused`).
 */
export async function ensureProjectRepository(cwd: string, deps: RepositoryDeps = LIVE): Promise<RepositoryOutcome> {
  let prepared: Prepared;
  try {
    prepared = await deps.prepare(cwd);
  } catch (reason) {
    return { state: "failed", message: `${folderName(cwd)} could not be made ready for its first commit: ${failure(reason)}` };
  }
  // An answer that is not the app's (no desktop to ask, a stub) is no answer, never read as one.
  if (!prepared || typeof prepared !== "object" || typeof prepared.state !== "string") {
    return { state: "failed", message: `${folderName(cwd)} could not be checked: the app gave no answer.` };
  }
  if (prepared.state === "ready") return { state: "ready" };
  if (prepared.state === "insideRepo") return { state: "left-alone", why: "inside-repo" };
  if (prepared.state === "holdsRepositories") return { state: "left-alone", why: "holds-repositories" };
  if (prepared.state === "notAFolder") return { state: "left-alone", why: "not-a-folder" };

  // Staged: the engine's secret scan reads it before anything is committed.
  let secrets: string[];
  try {
    secrets = await deps.scan(cwd);
  } catch (reason) {
    await deps.unstage(cwd).catch(() => undefined);
    return {
      state: "failed",
      message: `The first commit of ${folderName(cwd)} was not made, because the check for secrets could not run (${failure(reason)}). It is tried again when the project is opened.`,
    };
  }
  if (secrets.length > 0) {
    await deps.unstage(cwd).catch(() => undefined);
    return { state: "refused", files: secrets, message: secretMessage(cwd, secrets) };
  }
  try {
    const id = await deps.commit(cwd);
    return { state: "committed", id, initialised: prepared.initialised, gitignoreAdded: prepared.gitignoreAdded, keptOut: prepared.keptOut };
  } catch (reason) {
    await deps.unstage(cwd).catch(() => undefined);
    return { state: "failed", message: failure(reason) };
  }
}

/** Why an orchestration's Go must wait, in plain words; null when the project is ready or is another repository's. */
export function repositoryBlocker(outcome: RepositoryOutcome): string | null {
  return outcome.state === "refused" || outcome.state === "failed" ? outcome.message : null;
}

/** Runs one folder at a time and once: asked again while it is being made ready, the answer is the same one. */
const inFlight = new Map<string, Promise<RepositoryOutcome>>();

/** [`ensureProjectRepository`] for `cwd`, without two runs on one folder at once. */
export function ensureOnce(cwd: string, deps: RepositoryDeps = LIVE): Promise<RepositoryOutcome> {
  // A phone or a browser has no git of its own: the desktop that runs the workers makes the project ready.
  if (isWebClient()) return Promise.resolve({ state: "ready" });
  const running = inFlight.get(cwd);
  if (running) return running;
  const run = ensureProjectRepository(cwd, deps).finally(() => inFlight.delete(cwd));
  inFlight.set(cwd, run);
  return run;
}

/** What each folder was last told about, so a refused folder is said once, not at every open. */
const told = new Set<string>();

/** Says what the owner should hear of an outcome: a secret that stopped the commit, a failure, large files left out. */
export function announce(
  cwd: string,
  outcome: RepositoryOutcome,
  say: { error: typeof reportError; info: typeof reportInfo } = { error: reportError, info: reportInfo },
): void {
  const speak = (tone: "error" | "info", key: string, title: string, detail: string) => {
    const once = `${cwd}\n${key}\n${detail}`;
    if (told.has(once)) return;
    told.add(once);
    // The message is plain words already (`secretMessage`, `keptOutMessage`): it is what the card says.
    say[tone](`first-commit:${key}:${cwd}`, title, { say: detail });
  };
  if (outcome.state === "refused") speak("error", "secret", "A secret stopped the first commit", outcome.message);
  else if (outcome.state === "failed") speak("error", "failed", "The first commit was not made", outcome.message);
  else if (outcome.state === "committed" && outcome.keptOut.length > 0)
    speak("info", "large", "Large files were left out of the first commit", keptOutMessage(outcome.keptOut));
}

/** Every folder that becomes a project is made ready, by itself. Desktop only: the phone has no git to run. */
onProjectRemembered((path) => {
  if (isWebClient() || !looksLikeProject(path)) return;
  void ensureOnce(path)
    .then((outcome) => announce(path, outcome))
    .catch(() => undefined);
});
