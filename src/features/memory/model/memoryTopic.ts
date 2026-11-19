// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * The topic a memory item is filed under, as its writer named it (the owner, 2026-11-19: every lesson names its
 * topic, and memory never guesses). The engine reads the same `Topic:` line (`code_index::tools::reply_topic`) and
 * cuts a name the same way (`topic_of_line`, 60 characters, lower-cased).
 * Topic: memory topics
 */

/** The longest topic name, as the engine cuts one. */
export const TOPIC_NAME_CHARS = 60;

/** How many of a reply's first non-blank lines are read for its `Topic:` line, as the engine reads them. */
const REPLY_TOPIC_LINES = 3;

/**
 * A topic name: one line, spaces collapsed, lower-cased, cut to `TOPIC_NAME_CHARS`; null when nothing is left.
 * Topic: memory topics
 */
export function topicName(text: string): string | null {
  const name = text.replace(/\s+/g, " ").trim().toLowerCase().slice(0, TOPIC_NAME_CHARS).trim();
  return name || null;
}

/**
 * The topic an agent's reply names on one of its first lines (`Topic: ball physics`, markdown around it allowed),
 * or null when it names none.
 * Topic: memory topics
 */
export function replyTopic(reply: string): string | null {
  const lines = reply
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, REPLY_TOPIC_LINES);
  for (const line of lines) {
    const plain = line.replace(/[*`]/g, "").replace(/^[#>\-\s]+/, "");
    const named = /^topic\s*:\s*(.+)$/i.exec(plain);
    if (named) return topicName(named[1]!.replace(/\.$/, ""));
  }
  return null;
}
