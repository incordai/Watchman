// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { OrchEngineError } from "../engine/orchEngine";

/*
 * A GO THE ENGINE REFUSES IS THE LEAD'S TO SORT OUT, NEVER AN ERROR CARD (the owner, 2026-11-22, on the Mac: Go answered a bare
 * "409" four times; "it should tell us what to do; let the agent say what is wrong; the agent is allowed to fix the issue, and
 * explains it if it is out of the agent's reach"). The engine refuses a Go with its own sentence (`orch_api.rs` post_approve:
 * 409 for an old project's work on the default branch, 400 for a card it cannot start, such as too many workers or workers
 * before the first commit). That sentence goes to the lead as a turn: it fixes what it can and asks for Go again, or says in
 * plain words why it cannot. Read by `useOrchestrationHost.ts` confirm. A failure that is no refusal (the engine down, a 5xx)
 * is not handed over: there is nothing for the lead to fix.
 */

/** The statuses whose answer is a refusal with a reason the lead can act on. */
const REFUSALS = new Set([400, 409, 422]);

/** The engine's reason when `error` is a refused Go, else null. */
export function goRefusalReason(error: unknown): string | null {
  if (!(error instanceof OrchEngineError) || !REFUSALS.has(error.status)) return null;
  const reason = error.reason.trim();
  return reason ? reason : null;
}

/** The lead's turn for a refused Go: the engine's words, fenced as the engine's, and what the lead does with them. */
export function goRefusedPrompt(reason: string): string {
  return [
    "The owner pressed Go on your orchestration card, and the memory engine refused to start it. Its reason, word for word:",
    "<engine_refusal>",
    reason,
    "</engine_refusal>",
    "If you can fix this yourself with your tools, do it now (for example make the branch or worktree it asks for, or the first commit), then tell the owner in one or two plain sentences what you did and ask them to press Go again. If it is out of your reach, explain to the owner in plain words what is wrong and the one thing they need to do. Do not start any work of the card yourself.",
  ].join("\n");
}
