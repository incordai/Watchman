// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { copyPath, movePath, renamePath } from "../../../platform/tauri/fs";
import { engineJson } from "../../memory/model/memoryEngine";

/*
 * THE OWNER'S IMPORT IS NEVER AN AGENT'S WORK (the owner, 2026-11-23: code imported or copied in never holds a commit).
 * An agent's commit is judged on what changed since its session began (engine `cli/commit_baseline.rs`); a file Watchman
 * brings into a project for the owner while a session runs (files pasted or dropped from elsewhere, a cut and paste, a
 * duplicate or a rename in the file tree) would otherwise be new since that start. Each copy, move and rename Watchman
 * makes goes through here, and the engine is told (`POST /v1/memory/guard/baseline/adopt`), so every session baseline
 * there takes it as the owner left it. A copy or move inside the project keeps its source's start in the engine, so an
 * agent's change in the source stays judged in the copy. An engine that does not answer leaves the import judged, never
 * passed; the call is logged by `engineJson`, and the copy itself stands.
 */

/** One file or folder brought in: where it is now, and where it came from. */
export type Brought = { path: string; from?: string };

/**
 * Tells the engine the owner brought `items` in, so the session baselines there take them. Never throws: a refusal or
 * an engine that is down is logged by `engineJson` and the import stays judged. Called by `copyIn`, `moveIn` and
 * `renameIn`.
 */
export async function adoptIntoBaselines(items: Brought[]): Promise<void> {
  if (items.length === 0) return;
  try {
    await engineJson(ENGINE_API.guard.baselineAdopt, { json: { items } });
  } catch {
    // Logged by engineJson (`engine.refused` / `engine.unreachable`): the import stays judged at the next commit.
  }
}

/**
 * Copies `from` into `destParent` for the owner (`copyPath`) and adopts the copy into the session baselines. Returns the
 * new path. Called by `FileTree.tsx` for a paste, a drop of files from elsewhere and a duplicate; siblings: `moveIn`,
 * `renameIn`.
 */
export async function copyIn(from: string, destParent: string): Promise<string> {
  const created = await copyPath(from, destParent);
  await adoptIntoBaselines([{ path: created, from }]);
  return created;
}

/**
 * Moves `from` into `destParent` for the owner (`movePath`) and adopts it at its new place, keeping its start. Returns
 * the new path. Called by `FileTree.tsx` for a cut and paste; siblings: `copyIn`, `renameIn`.
 */
export async function moveIn(from: string, destParent: string): Promise<string> {
  const created = await movePath(from, destParent);
  if (created !== from) await adoptIntoBaselines([{ path: created, from }]);
  return created;
}

/**
 * Renames `path` to `name` for the owner (`renamePath`) and adopts it under its new name, keeping its start: a file
 * that was untracked when the session began is no newer for its new name. Returns the new path. Called by
 * `FileTree.tsx` for a rename; siblings: `moveIn`, `copyIn`.
 */
export async function renameIn(path: string, name: string): Promise<string> {
  const renamed = await renamePath(path, name);
  if (renamed !== path) await adoptIntoBaselines([{ path: renamed, from: path }]);
  return renamed;
}
