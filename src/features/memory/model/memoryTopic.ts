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

/** A reply line as `replyTopic` reads it: trimmed, its markdown marks taken off. */
const plainLine = (line: string) => line.trim().replace(/[*`_]/g, "").replace(/^[#>\-\s]+/, "");

/**
 * The reply as the owner sees and hears it: without its `Topic:` line (the owner, 2026-11-19: "the topic is for memory,
 * not for the user to see or the voice to read; it stays in the chat but is not visible in any chat"). The saved reply
 * keeps it, so memory files the turn by it ([`replyTopic`]); only what is drawn and said leaves it out, with the blank
 * line after it. While the reply streams in, a first line that is still on its way to `Topic:` is held back too, so
 * the line never flashes up before it is complete.
 * Called by `sessions/ui/assistantText.tsx`, `AgentTranscript.tsx`, `BtwInline.tsx` and `voice/model/speakable.ts`.
 * Topic: memory topics
 */
export function withoutReplyTopic(reply: string, streaming = false): string {
  const lines = reply.split(/\r?\n/);
  const out: string[] = [];
  let inFence = false;
  let nonBlankSeen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }
    if (!trimmed) {
      out.push(line);
      continue;
    }
    nonBlankSeen += 1;
    const plain = plainLine(line);
    const last = i === lines.length - 1;
    // Still arriving: "To", "Topic", "Topic:" as the reply's first line so far.
    if (streaming && last && nonBlankSeen === 1 && plain.length > 0 && "topic:".startsWith(plain.toLowerCase())) {
      return "";
    }
    // Hide standalone `Topic: <name>` metadata lines anywhere in the UI (kept in raw storage for background memory).
    if (/^topic\s*:\s*\S/i.test(plain) || (nonBlankSeen <= REPLY_TOPIC_LINES && /^topic\s*:/i.test(plain))) {
      // Also drop one immediately following blank line so removing Topic: leaves no awkward gap.
      if (i + 1 < lines.length && !lines[i + 1]!.trim()) {
        i += 1;
      }
      continue;
    }
    out.push(line);
  }

  return out.join("\n").replace(/^\n+/, "");
}
