// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readTopic, sessionTopicId } from "../../memory/model/topicMemory";
import type { MemoryHit } from "./chatMemory";

/*
 * A chat's memory for one reply, by topic. Every chat page scope comes
 * through here — the Chat window, each agent, each company and department
 * (`chatScope.ts`, spaces `SpacesView.tsx`), and any chat added later — so
 * every reply carries this chat's topic id and names what it recalls by the
 * topics it belongs to, as a coding session does (`topicMemory.ts`).
 *
 * A saved conversation is a session to the engine: each of its turns joins
 * the topic minted from `session <conversation id>` (engine
 * session_topics.rs), in the user's own topics file for the Chat window and
 * in the project for an agent, company or department. A recalled hit names
 * its topics when the engine says (`topic_ids`), else its conversation's.
 *
 * Called by ChatPage.tsx before each reply; `chatPrompt.ts` buildChatPrompt
 * puts it in the prompt.
 */

/** How much remembered context rides along. */
export const MEMORY_CHARS = 4_000;
/** Characters of one remembered turn. */
const HIT_CHARS = 700;
/** Topics of a project whose labels are read, for a reply to name them by. */
const LABELLED_TOPICS = 4;

export type ChatTopicMemory = {
  /** This chat's own topic id. */
  topic: string;
  /** What earlier chats hold, grouped by topic, within `MEMORY_CHARS`. */
  lines: string[];
  /**
   * The same recalled turns as plain text, one each, with no topic headings:
   * what Incord Mini is handed (`chatPrompt.ts` plainChatTurns). Given `lines`,
   * a 2B model lost the question behind the headings and answered an older
   * one (the owner, 2026-10-29: "why is the chat repeating the same answer").
   */
  notes: string[];
};

/**
 * This chat's topic and what `hits` recall from OTHER chats (this chat's own
 * turns are already in the conversation), grouped by topic in the order
 * recall ranked them. A project's topics are named by their label when the
 * engine has one; a label that can't be read leaves the topic named by id.
 */
export async function chatTopicMemory(
  hits: MemoryHit[],
  chatId: string,
  budget: number = MEMORY_CHARS,
): Promise<ChatTopicMemory> {
  const topic = await sessionTopicId(chatId);
  const groups = new Map<string, { space?: string; lines: string[] }>();
  const notes: string[] = [];
  let used = 0;
  for (const hit of hits) {
    if (hit.convId === chatId) continue;
    const text = hit.content.replace(/\s+/g, " ").trim().slice(0, HIT_CHARS);
    if (!text) continue;
    used += text.length;
    if (used > budget) break;
    // A hit that names neither its topics nor its conversation is grouped under no topic ("").
    const id = hit.topicIds?.[0] ?? (hit.convId ? await sessionTopicId(hit.convId) : "");
    const group = groups.get(id) ?? { space: hit.space, lines: [] };
    group.lines.push(`  - (${hit.role || "note"}) ${text}`);
    groups.set(id, group);
    notes.push(text);
  }
  const labelled = [...groups.entries()].filter(([id, group]) => id && group.space).slice(0, LABELLED_TOPICS);
  const labels = new Map(
    await Promise.all(
      labelled.map(async ([id, group]) => {
        const read = await readTopic(id, { project: group.space! }, true).catch(() => null);
        return [id, read && read.label !== id ? read.label : ""] as const;
      }),
    ),
  );
  const lines = [...groups.entries()].flatMap(([id, group]) => {
    const label = labels.get(id);
    const head = id ? `- Topic ${id}${label ? ` (${label})` : ""}:` : "- From an earlier chat:";
    return [head, ...group.lines];
  });
  return { topic, lines, notes };
}
