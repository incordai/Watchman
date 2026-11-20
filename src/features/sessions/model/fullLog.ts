// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * WHICH AGENTS ARE IN THE FULL SESSION LOG. Watchman writes every line these agents say and are
 * told to a log in the desktop's database (`src-tauri/src/session_events.rs`) and the desktop
 * sends that log to the memory engine itself (`src-tauri/src/session_capture.rs`). Memory reads
 * the chat from there, never from the agent's transcript file, so Watchman does not also post the
 * chat's text (`sessionSaver.ts`).
 *
 * Keep this list the same as `SENT_TO_MEMORY` (`sent_to_memory`) in `session_events.rs`, which
 * is the set of agents the desktop sends to the memory engine: both change together, and only
 * then does the old saving stop for an agent. Every agent is LOGGED (`supports`), but one not
 * listed is not sent from the log, so it is still saved by `sessionSaver.ts`. The entries are
 * harness ids (`HarnessId` in `session.ts`), which are also the names each provider logs under
 * (`eventLog.agent`); the Local LLM chat provider is not a coding session and is not logged.
 */
export const FULL_LOG_AGENTS: ReadonlySet<string> = new Set([
  "claude",
  "codex",
  "copilot",
  "cursor",
  "grok",
  "opencode",
  "pi",
  "omp",
  "fx",
  "hermes",
  "incode",
  "antigravity",
]);

/** Whether this agent's chats are kept in the full log (and so reach memory from it). */
export function isInFullLog(harness: string): boolean {
  return FULL_LOG_AGENTS.has(harness);
}
