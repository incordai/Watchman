// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { ENGINE_API } from "../../../config/engineApi";
import { copyPath, movePath, renamePath } from "../../../platform/tauri/fs";
import { appLog } from "../../../shared/appLog";
import { fetchEngine } from "../../memory/model/memoryEngine";

/*
 * THE OWNER'S IMPORT IS NEVER AN AGENT'S WORK (the owner, 2026-11-23: code imported or copied in never holds a commit).
 * An agent's commit is judged on what changed since the repository's starting point (engine `cli/commit_baseline.rs`); a
 * file Watchman brings into a project for the owner (files pasted or dropped from elsewhere, a cut and paste, a duplicate
 * or a rename in the file tree) would otherwise be new since then. Each copy, move and rename Watchman makes goes through
 * here, and the engine is told (`POST /v1/memory/guard/baseline/adopt`), so the starting point takes it as the owner left
 * it. A copy or move inside the project keeps its source's start in the engine, so an agent's change in the source stays
 * judged in the copy. The call carries the owner app's key (`engine_owner_key`): the engine takes an adoption from
 * Watchman alone, never from an agent's own call. An engine that refuses or does not answer leaves the import judged,
 * never passed; it is logged, and the copy itself stands.
 */

/** One file or folder brought in: where it is now, and where it came from. */
export type Brought = { path: string; from?: string };

/** One file's exact content as the engine's secret scan read it (engine `api/commit_scan_api.rs`): its path and git blob. */
export type Scanned = { path: string; blob: string };

/** The header the owner app's key travels in (engine `api/baseline_api.rs` OWNER_KEY_HEADER). */
const OWNER_KEY_HEADER = "x-incord-owner-key";

/**
 * The adopt call itself, with the owner app's key: resolves with the engine's answer when it took it, rejects with why
 * otherwise (logged). Called by `adoptIntoBaselines` and `adoptStaged`.
 */
async function postAdopt(body: {
  items: Array<Brought & { staged?: boolean; expect?: Scanned[] }>;
  allow_secrets?: string[];
}): Promise<Record<string, unknown>> {
  const route = ENGINE_API.guard.baselineAdopt;
  let response: Response;
  try {
    const key = await invoke<string>("engine_owner_key");
    response = await fetchEngine(route, {
      method: "POST",
      headers: { "content-type": "application/json", [OWNER_KEY_HEADER]: key },
      body: JSON.stringify(body),
    });
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    appLog("engine.unreachable", `POST ${route}: ${why}`);
    throw new Error(`the memory engine could not be told (${why})`);
  }
  if (!response.ok) {
    const said = (await response.text().catch(() => "")).slice(0, 300);
    appLog("engine.refused", `POST ${route}: ${response.status} ${said}`);
    throw new Error(`the memory engine answered ${response.status}${said ? `: ${said}` : ""}`);
  }
  const answer: unknown = await response.json().catch(() => ({}));
  return answer && typeof answer === "object" ? (answer as Record<string, unknown>) : {};
}

/**
 * Tells the engine the owner brought `items` in, so the repository's starting point takes them. Never throws: a missing
 * key, a refusal or an engine that is down is logged and the import stays judged. Called by `copyIn`, `moveIn` and
 * `renameIn`.
 */
export async function adoptIntoBaselines(items: Brought[]): Promise<void> {
  if (items.length === 0) return;
  await postAdopt({ items }).then(
    () => undefined,
    () => undefined,
  );
}

/**
 * THE OWNER'S OWN COMMIT PASSES THE ENGINE'S PRE-COMMIT HOOK ON ITS MERITS, never by skipping it: what Watchman staged in
 * `cwd` (a project's first commit, Go's baseline) becomes the repository's starting point, and the files the owner's (or
 * the proxy's) answer to the secret card approved (`allowSecrets`) are let past the secret scan with exactly their content.
 * BOUND TO WHAT WAS SCANNED (the engine's third review, 2026-11-24, FO-4): `scanned` is every file's content the scan read
 * before the card was asked; the engine refuses when the staging changed while the card waited, and never adopts content an
 * agent changed since a recorded start (engine `commit_baseline.rs` adopt_index). With no start recorded the engine adopts
 * nothing and asks the owner ONE card instead: `asked` is then true and `card` its token, which Go waits on. `files` is how
 * many files the starting point took. Rejects with why when the engine did not take it; the commit is then not made.
 * Called by `projects/model/projectRepository.ts` before its commit.
 */
export async function adoptStaged(
  cwd: string,
  allowSecrets: readonly string[],
  scanned: readonly Scanned[],
): Promise<{ asked: boolean; card: string; files: number }> {
  const answer = await postAdopt({ items: [{ path: cwd, staged: true, expect: [...scanned] }], allow_secrets: [...allowSecrets] });
  return {
    asked: answer.asked === true,
    card: typeof answer.card === "string" ? answer.card : "",
    files: typeof answer.files === "number" ? answer.files : 0,
  };
}

/**
 * Copies `from` into `destParent` for the owner (`copyPath`) and adopts the copy into its repository's starting point. Returns the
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
