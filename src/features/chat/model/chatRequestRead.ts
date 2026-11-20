// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson } from "../../memory/model/memoryEngine";
import { appLog } from "../../../shared/appLog";
import type { MemoryScope } from "./chatMemory";

/*
 * THE REQUEST READER ON THE CHAT PAGE (the owner, 2026-11-19: "the prompt reader needs to work in chat too, not only
 * in session chats"). An agent's session gets it from the engine's prompt hook (Inmem `hooks_session.rs`
 * prompt_read_block); the Chat page sends straight to the model, so it asks the engine's reader itself
 * (`/v1/memory/prompt/read`, the title job's model, short messages skipped) and adds the block to the prompt as the
 * hook adds it to an agent's (`render_prompt_read`). It is read where the chat SAVES (`chatMemory.ts` MemoryScope):
 * the user's own chat lives in the engine's fixed home for chat, `personal` (Inmem `project_id.rs` PERSONAL_ID, read
 * by `user_chat_api.rs`), whatever the chat is called (work, personal, the default); a group's chat in its own space.
 * A reader that is slow or down adds nothing: the chat never waits on it past `READ_WAIT_MS`.
 * Called by `chatReply.ts`; the block goes into `buildChatPrompt` (`chatPrompt.ts`).
 */

/** The engine's fixed home for the user's own chat (Inmem `project_id.rs` PERSONAL_ID), never a chat's own name. */
export const USER_CHAT_HOME = "personal";

/** Where the engine keeps a chat's memory: the user chat's home, or the group's space. */
export function readProject(scope: MemoryScope): string {
  return "userChat" in scope ? USER_CHAT_HOME : scope.space;
}

/** The engine answers within its own limit (5 s, `READ_TIMEOUT`); the chat waits this long at most, as the hook does. */
export const READ_WAIT_MS = 7_000;

/** The engine's answer as the hook renders it (Inmem `render_prompt_read`); "" for a skipped or unreadable answer. */
export function renderRequestRead(answer: unknown): string {
  const v = answer && typeof answer === "object" ? (answer as Record<string, unknown>) : {};
  if (typeof v.topic !== "string" || typeof v.request !== "string" || !v.topic.trim() || !v.request.trim()) return "";
  const related = (Array.isArray(v.related) ? v.related : [])
    .map((t) => (t && typeof t === "object" ? (t as Record<string, unknown>) : {}))
    .filter((t) => typeof t.id === "string" && typeof t.label === "string")
    .map((t) => `\`${String(t.id)}\` ${String(t.label)}`);
  return [
    "## The request, read for you — the owner's own words above stand where this differs",
    `Topic: ${v.topic.trim()}`,
    `Request: ${v.request.trim()}`,
    ...(related.length ? [`Related topics (\`topic_get <id>\` opens one): ${related.join(" · ")}`] : []),
  ].join("\n");
}

/** The engine's reason a message was not read (`{skipped: "short" | "slow" | "no model" | …}`), or "no reading". */
export function skippedWhy(answer: unknown): string {
  const skipped = answer !== null && typeof answer === "object" ? (answer as { skipped?: unknown }).skipped : undefined;
  return typeof skipped === "string" && skipped.trim() !== "" ? skipped : "no reading";
}

/** The request-reader block for `prompt`, read where the chat saves (`scope`), or "" (skipped, slow, down, unsaved). */
export async function chatRequestBlock(prompt: string, scope: MemoryScope | null): Promise<string> {
  if (!scope || !prompt.trim()) return "";
  try {
    const answer = await engineJson(ENGINE_API.memory.promptRead, {
      json: { project: readProject(scope), prompt },
      timeoutMs: READ_WAIT_MS,
    });
    const block = renderRequestRead(answer);
    // Said, not silent: the Mac's chat once went without the reading on every message and nothing showed it.
    appLog("chat.read", block ? "read" : `skipped ${skippedWhy(answer)}`);
    return block;
  } catch (error) {
    appLog("chat.read", `failed: ${error instanceof Error ? error.message : String(error)}`);
    return "";
  }
}
