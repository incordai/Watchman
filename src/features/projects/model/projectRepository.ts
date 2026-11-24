// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { ENGINE_API } from "../../../config/engineApi";
import { isWebClient } from "../../../platform/web/mode";
import { engineJson, list, record } from "../../memory/model/memoryEngine";
import { awaitProxyVerdict, raiseCard } from "../../memory/model/proxyReview";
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
 * BEFORE GO, THE RUN MAKES ITS BASELINE ITSELF (the owner, 2026-11-23, binding: the owner is NEVER asked for routine setup; the
 * Mac's incord-website was imported and left uncommitted, so every file in the workers' checkouts was an unexpected change and no
 * finished task could be accepted): a repository that has a commit but holds files no commit holds commits them as the run's
 * baseline (`baseline`), obeying its `.gitignore`, with no one asked.
 * The commit is SAFE: very large files are left out and named, and the engine's own secret scan (the one every agent's commit
 * meets, which reads secret VALUES, never names) reads what is staged first. A secret is put to the proxy first, on a card the
 * owner sees only when the proxy cannot decide (`raiseCard`, source forward): a yes commits, anything else undoes the staging
 * and tells the owner which file in plain words. No one is ever told to type a command. The git work is
 * `src-tauri/src/project_repo.rs`; the scan is `POST /v1/memory/guard/commit-scan`.
 * BEFORE GO A SECRET IS A FIX, NEVER A BLOCK (the owner, 2026-11-23): each secret line the scan found is moved into the
 * project's secret store first (`project_secrets.rs` hide_found: the code then reads it from the environment), so the key
 * never enters git history; only one that cannot be moved is put to the proxy, and a no leaves just its files out of the
 * baseline, where the run's intake lists them. Go goes on.
 */

/** What `project_repo_prepare` answers (`project_repo.rs` `Prepared`). */
export type Prepared = {
  state: "ready" | "insideRepo" | "holdsRepositories" | "staged" | "notAFolder";
  initialised: boolean;
  gitignoreAdded: boolean;
  keptOut: string[];
  /** What is staged is the run's baseline: a repository with a commit, and files no commit holds. */
  baseline?: boolean;
};

export type RepositoryOutcome =
  /** It already had a commit: nothing was touched. */
  | { state: "ready" }
  /** Not Watchman's to make a repository in: it is inside another one, holds other checkouts (a worktrees folder, a folder of
   * projects: `project_repo.rs` holds_checkouts), or is not a folder. */
  | { state: "left-alone"; why: "inside-repo" | "holds-repositories" | "not-a-folder" }
  /** `hidden`: the `file:line` secrets moved into the store before a baseline; `secretsLeftOut`: the files left out of it. */
  | { state: "committed"; id: string; initialised: boolean; gitignoreAdded: boolean; keptOut: string[]; hidden?: string[]; secretsLeftOut?: string[] }
  /** The engine's secret scan found a secret: no commit was made, the staging was undone. */
  | { state: "refused"; files: string[]; message: string }
  | { state: "failed"; message: string };

/** What the work is done with; tests give their own. */
export type RepositoryDeps = {
  /** Stages the first commit, or with `baseline` (before Go) the files a repository with a commit does not hold yet. */
  prepare: (cwd: string, baseline: boolean) => Promise<Prepared>;
  commit: (cwd: string, baseline: boolean) => Promise<string>;
  unstage: (cwd: string) => Promise<void>;
  /** The staged files that hold a secret, by the engine's scan. Rejects when the scan could not run. */
  scan: (cwd: string) => Promise<string[]>;
  /** Puts the staged secret `files` to the proxy (the owner only if the proxy cannot decide): true for a yes. */
  ask: (cwd: string, files: readonly string[]) => Promise<boolean>;
  /** The secret lines the engine's scan found in what is staged (its `found`); none when it names no line. */
  scanFound: (cwd: string) => Promise<FoundSecret[]>;
  /** Moves each found line's secret into the project's store (`project_secrets_hide_found`); each line's outcome. */
  hideFound: (cwd: string, found: readonly FoundSecret[]) => Promise<HiddenFound[]>;
  /** Unstages just these files, so they stay out of the commit. */
  unstageFiles: (cwd: string, files: readonly string[]) => Promise<void>;
};

/** A secret line the scan found. */
export type FoundSecret = { file: string; line: number };
/** What became of one: its name in the store, or why it was left. */
export type HiddenFound = FoundSecret & { name: string | null; left: string | null };

/** How long a card about a secret in the commit is waited on before the commit is left undone, to be tried at the next Go. */
const SECRET_CARD_WAIT_MS = 30 * 60_000;

/**
 * The card for a secret in a project's first or baseline commit: raised for the proxy first (`raiseCard`, source forward; the
 * owner sees it only when the proxy cannot decide) and waited on; true when it is approved. A card the engine declines, or no
 * answer within SECRET_CARD_WAIT_MS, is no. Called by LIVE.ask for [`ensureProjectRepository`].
 */
async function askAboutSecret(cwd: string, files: readonly string[]): Promise<boolean> {
  const raised = await raiseCard({
    title: `A file of ${folderName(cwd)} looks like it holds a secret: commit it?`,
    detail: [
      `project: ${cwd}`,
      `Watchman is committing the project's files as they are (its first commit, or the baseline before an orchestration run).`,
      `The secret scan found what looks like a real key, password or token in: ${files.join(", ")}.`,
      "These secrets could not be moved into the project's secret store by themselves (a file that cannot read the environment).",
      "Approve to commit these files as they are. Deny to leave them out of the commit: before an orchestration run the rest is committed and the run goes on, with these files on its list of issues; a first commit is left undone. The files stay as they are.",
    ].join("\n"),
    project: cwd,
    own: false,
  });
  if (!("token" in raised)) return false;
  const until = Date.now() + SECRET_CARD_WAIT_MS;
  while (Date.now() < until) {
    const verdict = await awaitProxyVerdict(raised.token).catch(() => null);
    if (verdict) return verdict.verb === "approve";
  }
  return false;
}

const LIVE: RepositoryDeps = {
  prepare: (cwd, baseline) => invoke<Prepared>("project_repo_prepare", { cwd, baseline }),
  commit: (cwd, baseline) => invoke<string>("project_repo_commit", { cwd, baseline }),
  unstage: (cwd) => invoke<void>("project_repo_unstage", { cwd }),
  scan: async (cwd) => {
    const body = record(await engineJson(ENGINE_API.guard.commitScan, { json: { cwd } }));
    return list(body.files).filter((file): file is string => typeof file === "string");
  },
  ask: askAboutSecret,
  scanFound: async (cwd) => {
    const body = record(await engineJson(ENGINE_API.guard.commitScan, { json: { cwd } }));
    return list(body.found)
      .map((raw) => record(raw))
      .filter((f) => typeof f.file === "string" && Number.isInteger(f.line))
      .map((f) => ({ file: f.file as string, line: f.line as number }));
  },
  hideFound: (cwd, found) => invoke<HiddenFound[]>("project_secrets_hide_found", { cwd, found }),
  unstageFiles: (cwd, files) => invoke<void>("project_repo_unstage_files", { cwd, files }),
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
 * Makes `cwd` a repository with a commit, as the list above says, and answers what it did; with `baseline` (an orchestration's
 * Go) the files a repository with a commit does not hold yet are committed as the run's baseline. Never throws: whatever goes
 * wrong is the answer (`failed`, `refused`). Called by [`ensureOnce`].
 */
export async function ensureProjectRepository(cwd: string, deps: RepositoryDeps = LIVE, baseline = false): Promise<RepositoryOutcome> {
  let prepared: Prepared;
  try {
    prepared = await deps.prepare(cwd, baseline);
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
  // Before Go a secret is a fix, never a block: each line found is moved into the project's store first, then the files are
  // staged and scanned again, so the baseline never holds the key.
  const hidden: string[] = [];
  if (secrets.length > 0 && baseline) {
    const found = await deps.scanFound(cwd).catch(() => []);
    const done = found.length > 0 ? await deps.hideFound(cwd, found).catch(() => []) : [];
    hidden.push(...done.filter((f) => f.name).map((f) => `${f.file}:${f.line}`));
    if (hidden.length > 0) {
      try {
        await deps.prepare(cwd, true);
        secrets = await deps.scan(cwd);
      } catch (reason) {
        await deps.unstage(cwd).catch(() => undefined);
        return { state: "failed", message: `The baseline of ${folderName(cwd)} was not made, because the check for secrets could not run again (${failure(reason)}). It is tried again at the next Go.` };
      }
    }
  }
  // A real secret is put to the proxy first, the owner only when it cannot decide; only a yes commits it. Before Go a no leaves
  // just those files out of the baseline, and the run's intake lists them; for a first commit it leaves the commit undone.
  let secretsLeftOut: string[] = [];
  if (secrets.length > 0 && !(await deps.ask(cwd, secrets).catch(() => false))) {
    if (!baseline) {
      await deps.unstage(cwd).catch(() => undefined);
      return { state: "refused", files: secrets, message: secretMessage(cwd, secrets) };
    }
    try {
      await deps.unstageFiles(cwd, secrets);
    } catch (reason) {
      await deps.unstage(cwd).catch(() => undefined);
      return { state: "failed", message: `The baseline of ${folderName(cwd)} was not made: the files holding a secret could not be left out (${failure(reason)}).` };
    }
    secretsLeftOut = secrets;
  }
  try {
    const id = await deps.commit(cwd, !!prepared.baseline);
    return {
      state: "committed",
      id,
      initialised: prepared.initialised,
      gitignoreAdded: prepared.gitignoreAdded,
      keptOut: prepared.keptOut,
      ...(hidden.length > 0 ? { hidden } : {}),
      ...(secretsLeftOut.length > 0 ? { secretsLeftOut } : {}),
    };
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

/**
 * [`ensureProjectRepository`] for `cwd`, without two runs on one folder at once; `baseline` for an orchestration's Go
 * (`OrchestrationPreview.tsx`), none when a folder becomes a project (below).
 */
export function ensureOnce(cwd: string, deps: RepositoryDeps = LIVE, baseline = false): Promise<RepositoryOutcome> {
  // A phone or a browser has no git of its own: the desktop that runs the workers makes the project ready.
  if (isWebClient()) return Promise.resolve({ state: "ready" });
  const key = `${baseline ? "baseline" : "first"}\n${cwd}`;
  const running = inFlight.get(key);
  if (running) return running;
  const run = ensureProjectRepository(cwd, deps, baseline).finally(() => inFlight.delete(key));
  inFlight.set(key, run);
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
