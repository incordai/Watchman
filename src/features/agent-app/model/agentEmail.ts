// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import type { AgentToolsHost, EmailInbox, EmailWaited } from "./agentTools";

/**
 * The email inboxes an agent tests logins with, as the window reaches them: the native commands of
 * `src-tauri/src/agent_email/mod.rs`. Every call names the session, which is what makes the native side refuse an inbox another
 * session made. The mailbox's password and token never come up here: the native side keeps them.
 *
 * Used by: `src/app/hooks/useOrchestrationHost.ts` (the `email` of the tool host handed to `handleAgentTool`,
 * `agentTools.ts`). Sibling: `releaseSessionInboxes`, called when a session is removed or archived
 * (`src/features/sessions/model/sessionRemoval.ts`).
 */
export const emailHost: AgentToolsHost["email"] = {
  create: (sessionId, via) => invoke<EmailInbox>("agent_email_new", { sessionId, via }),
  wait: (sessionId, id, filter, seconds) =>
    invoke<EmailWaited>("agent_email_wait", { sessionId, id, from: filter.from ?? null, subject: filter.subject ?? null, wait: seconds }),
  remove: (sessionId, id) => invoke<void>("agent_email_delete", { sessionId, id }),
};

/**
 * Removes every inbox a session's agent made: its session was removed or archived. Never throws, so it cannot hold a removal up;
 * the app's exit and a window's close remove what is left (`agent_email`).
 */
export async function releaseSessionInboxes(sessionId: string): Promise<void> {
  try {
    await invoke<number>("agent_email_end", { sessionId });
  } catch {
    // No native side (the browser build) or the service is unreachable: nothing to release here.
  }
}
