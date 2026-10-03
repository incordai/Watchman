import type { ToolPreview } from "../../sessions/model/session";
import { firstSentences, speakableText, wordCount } from "./speakable";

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
 * its opening sentences are spoken instead: the turn still says something.
 */
export async function spokenReply(
  reply: string,
  summarize?: (prompt: string) => Promise<string>,
): Promise<string> {
  const clean = speakableText(reply);
  if (!clean || wordCount(clean) <= SPOKEN_WORD_LIMIT || !summarize) {
    return clean && wordCount(clean) > SPOKEN_WORD_LIMIT
      ? firstSentences(clean, SPOKEN_WORD_LIMIT)
      : clean;
  }
  try {
    const summary = speakableText(await summarize(spokenSummaryPrompt(reply)));
    // A summary longer than the reply's own opening is no summary.
    if (summary && wordCount(summary) <= SPOKEN_WORD_LIMIT * 2) return summary;
  } catch {
    // Spoken from the reply itself below.
  }
  return firstSentences(clean, SPOKEN_WORD_LIMIT);
}

/**
 * An approval is never summarized: it is built from the request itself, with
 * paths whole, so what is heard is exactly what is being asked for. It is
 * answered on screen, not by voice: a spoken "allow" would be sent as a
 * message, not as the approval.
 */
export function spokenApproval(
  agent: string,
  request: { title: string; preview?: ToolPreview },
): string {
  const what = speakableText(request.title, { keepPaths: true }).replace(/[.!?]$/, "");
  const file = request.preview?.path ?? request.preview?.fileName;
  const on = file && !what.includes(file) ? `, on ${file}` : "";
  return `${agent} is asking to: ${what}${on}. Approve or deny it on screen.`;
}
