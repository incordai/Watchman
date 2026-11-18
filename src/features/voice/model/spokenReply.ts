// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ToolPreview } from "../../sessions/model/session";
import { sentences, speakableText, wordCount } from "./speakable";

/** Past this many words a reply is summarized before it is spoken. */
export const SPOKEN_WORD_LIMIT = 60;

/** What a small model is asked for: what you would say, not what you would show. */
export function spokenSummaryPrompt(reply: string): string {
  return [
    "Rewrite this coding agent's reply as what you would say out loud to the person who asked for the work, in one to three short sentences.",
    "Say what was done, the result, and what is needed from them next. If the reply asks them a question, end with that question, asked plainly.",
    "Never read out code, file paths, ids, URLs or commands; name a file by its file name at most.",
    "Plain sentences only: no markdown, no lists, no preamble. Do not use any tools.",
    "",
    "Reply:",
    reply.slice(0, 12_000),
  ].join("\n");
}

/**
 * The words to speak for a finished reply. A short one is spoken as it is,
 * cleaned of code and marks; a long one is summarized. If the summary fails,
 * the whole reply is spoken: its opening alone stopped at whatever line reached
 * the word limit (the owner heard a reply end on its heading "How I'd build
 * it"), and a tap stops a long one.
 */
export async function spokenReply(
  reply: string,
  summarize?: (prompt: string) => Promise<string>,
): Promise<string> {
  const clean = speakableText(reply);
  if (!clean || wordCount(clean) <= SPOKEN_WORD_LIMIT || !summarize) return clean;
  try {
    const summary = speakableText(await summarize(spokenSummaryPrompt(reply)));
    // A summary longer than the reply's own opening is no summary.
    if (summary && wordCount(summary) <= SPOKEN_WORD_LIMIT * 2) return summary;
  } catch {
    // Spoken from the reply itself below.
  }
  return clean;
}

/** A notification is heard by its main line only, at most this many words; the rest is on screen. */
export const NOTIFICATION_WORD_LIMIT = 12;

/** The first sentence of `text`, spoken-clean with paths whole, cut to `NOTIFICATION_WORD_LIMIT` words, without its full stop. */
function mainLine(text: string): string {
  const first = sentences(speakableText(text, { keepPaths: true }))[0] ?? "";
  const words = first.split(/\s+/).filter(Boolean);
  const line = words.slice(0, NOTIFICATION_WORD_LIMIT).join(" ");
  return line.replace(/[.!?:;,]$/, "");
}

/**
 * An approval request as a notification: its main line, never the proxy's
 * reasoning or a summary. Answered on screen; in voice mode, also by a spoken
 * "approve" or "deny" as a whole phrase (voiceCommands.ts, turnSpeech.ts).
 */
export function spokenApproval(
  agent: string,
  request: { title: string; preview?: ToolPreview },
  /** The memory proxy handed the request back to the owner. */
  fromProxy = false,
): string {
  const what = mainLine(request.title);
  if (!what) return fromProxy ? "You have a proxy notification." : `You have an approval request from ${agent}.`;
  const file = request.preview?.path ?? request.preview?.fileName;
  const on = file && !what.includes(file) ? `, on ${file}` : "";
  return `${agent} is asking to: ${what}${on}.`;
}

/** Every kind of notification Watchman can say (readAloud.ts `readNotificationAloud`). */
export type SpokenNotificationKind =
  | "approval"
  | "question"
  | "finished"
  | "decision"
  | "proxy"
  | "inbox"
  | "activity"
  | "update"
  | "reminder";

/** What a notification without a main line is called. */
const UNTITLED: Record<SpokenNotificationKind, string> = {
  approval: "You have an approval request.",
  question: "You have a question notification.",
  finished: "An agent has finished.",
  decision: "You have a decision notification.",
  proxy: "You have a proxy notification.",
  inbox: "You have an inbox notification.",
  activity: "You have an activity notification.",
  update: "A Watchman update is available.",
  reminder: "You have a reminder.",
};

/** A notification's main line, as heard; its kind's name when it has none. */
export function spokenNotification(kind: SpokenNotificationKind, line = ""): string {
  const main = mainLine(line);
  return main ? `${main}.` : UNTITLED[kind];
}

/**
 * A decision card from Incord (the proxy's escalation, a guard confirmation,
 * an auditor finding) as a notification: its title, never its detail or the
 * proxy's note.
 */
export function spokenCard(card: { title: string }): string {
  return spokenNotification("decision", card.title);
}
