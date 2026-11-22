// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";

/*
 * A repo's worktree setup, `.watchman/worktree.json` (worktree_setup.rs):
 * a command run in each new worktree and folders linked in from the main
 * checkout. It comes from the repository, so it runs only once the user has
 * approved that exact file; any edit needs approving again.
 */

export type WorktreeSetupConfig = {
  setup: string | null;
  sharedDirectories: string[];
  /** SHA-256 of the file: what an approval is tied to. */
  hash: string;
  approved: boolean;
};

export type WorktreeSetupRun = {
  linked: string[];
  /** `null` when the file has no command. */
  exitCode: number | null;
  outputTail: string;
};

/** The setup a checkout's `.watchman/worktree.json` asks for, or `null` for none. */
export const worktreeSetupConfig = (cwd: string) =>
  invoke<WorktreeSetupConfig | null>("worktree_setup_config", { cwd });

/** Approve the file as shown; refused if it changed since. */
export const approveWorktreeSetup = (cwd: string, hash: string) =>
  invoke<void>("worktree_setup_approve", { cwd, hash });

/** Link the shared folders and run the command in `worktree`. */
export const runWorktreeSetup = (cwd: string, worktree: string) =>
  invoke<WorktreeSetupRun>("worktree_setup_run", { cwd, worktree });

/** What linking a project's installed packages into a worktree did (`worktree_link_dependencies`). */
export type DependencyLink = {
  linked: string[];
  /** Why the packages are not there, with the install to start with; `null` when they are, or none are needed. */
  reason: string | null;
};

/** Link the main checkout's installed `node_modules` into `worktree` when the lockfile is the same; runs no code. */
export const linkInstalledDependencies = (cwd: string, worktree: string) =>
  invoke<DependencyLink>("worktree_link_dependencies", { cwd, worktree });

/** Why a run failed, or `null` if it succeeded. */
export function setupFailure(run: WorktreeSetupRun): string | null {
  if (run.exitCode === null || run.exitCode === 0) return null;
  const tail = run.outputTail.trim();
  return `The setup command exited with code ${run.exitCode}.${tail ? `\n${tail}` : ""}`;
}

/**
 * Set up a worktree nobody is watching (an orchestration worker's): runs the
 * worktree's own setup only if it is already approved — there is no one to
 * ask. Resolves to why it was skipped, or `null`; throws when setup failed.
 */
export async function setUpApprovedWorktree(cwd: string, worktree: string): Promise<string | null> {
  const config = await worktreeSetupConfig(worktree);
  // NO SETUP FILE: the worker's checkout still gets the packages its project needs, linked from the main checkout when its
  // lockfile is the same (`worktree_setup.rs` link_installed_dependencies, the owner's Mac, 2026-11-21: no node_modules, so the
  // worker's tests could not run). What could not be linked comes back as words for the lead, with the install to start with.
  if (!config || (!config.setup && config.sharedDirectories.length === 0)) {
    return (await linkInstalledDependencies(cwd, worktree)).reason;
  }
  if (!config.approved) {
    return "This repository's worktree setup (.watchman/worktree.json) isn't approved, so the worker's checkout was not set up. Approve it once when creating a worktree from the picker.";
  }
  const failure = setupFailure(await runWorktreeSetup(cwd, worktree));
  if (failure) throw new Error(`Setting up the worker's checkout failed. ${failure}`);
  return null;
}

/** What a config will do, in one line for the user to read. */
export function describeSetup(config: WorktreeSetupConfig): string {
  const parts: string[] = [];
  if (config.setup) parts.push(`run \`${config.setup}\``);
  if (config.sharedDirectories.length) parts.push(`link ${config.sharedDirectories.join(", ")} from the main checkout`);
  return parts.join(" and ");
}
