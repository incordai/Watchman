// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { engineJson } from "../../../features/memory/model/memoryEngine";

/**
 * A session Watchman removes ends for good, and a killed agent runs no
 * SessionEnd hook, so nothing cleaned the scratch files it made in
 * `<project>/.claude/temp` (the owner, 2026-10-30: "when work ends, agents'
 * hooks clean the temp they made"; 2026-11-05: 44,649 files, 1,672 MB).
 * The engine ends the session itself instead: `POST /v1/memory/session/temp`
 * with `op: "finish"` drops the session's record and removes what it made
 * there, exactly as the hook would have (Inmem
 * `api/temp_api.rs`, `cli/temp_sweep.rs` finish_session).
 *
 * What was used within the last two hours stays: a turn Watchman cancelled a
 * moment ago may have left a test or a build still running, and the engine's
 * sweep takes it once it has been idle for two days.
 */
export const SESSION_TEMP_PATH = "/v1/memory/session/temp";
export const SCRATCH_KEEP_SECS = 2 * 60 * 60;

type EngineCall = (
  path: string,
  init: { json: unknown; timeoutMs: number },
) => Promise<unknown>;

/**
 * Ask the engine to end `providerSessionId` (the agent's own session id, the
 * one its hooks report). Never throws: a session is removed whatever the
 * engine says. Nothing happens for a session that never had a provider id.
 */
export async function finishSessionScratch(
  providerSessionId: string | undefined,
  call: EngineCall = engineJson,
): Promise<void> {
  const id = providerSessionId?.trim();
  if (!id) return;
  try {
    await call(SESSION_TEMP_PATH, {
      json: { op: "finish", session_id: id, keep_secs: SCRATCH_KEEP_SECS },
      timeoutMs: 15_000,
    });
  } catch {
    // The engine may be down or the session unknown to it; its own sweep
    // cleans the folder either way.
  }
}
