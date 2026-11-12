/*
 * WHICH AGENTS ARE IN THE FULL SESSION LOG. Watchman writes every line these agents say and are
 * told to a log in the desktop's database (`src-tauri/src/session_events.rs`) and the desktop
 * sends that log to the memory engine itself (`src-tauri/src/session_capture.rs`). Memory reads
 * the chat from there, never from the agent's transcript file, so Watchman does not also post the
 * chat's text (`sessionSaver.ts`).
 *
 * Keep this list the same as `supports` in `session_events.rs`: an agent added there is added
 * here, and only then does the old saving stop for it. An agent not listed is still saved by
 * `sessionSaver.ts`.
 */
export const FULL_LOG_AGENTS: ReadonlySet<string> = new Set(["claude"]);

/** Whether this agent's chats are kept in the full log (and so reach memory from it). */
export function isInFullLog(harness: string): boolean {
  return FULL_LOG_AGENTS.has(harness);
}
