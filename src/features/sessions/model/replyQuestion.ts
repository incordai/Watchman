import type { Session } from "./session";

/*
 * A decision an agent asked in prose, offered as buttons (issue 31). Agents
 * are told to ask with their question tool, which opens a card the owner,
 * their console and their proxy can all answer; a reply that still ends with
 * a question to the owner raised no card and was easy to miss. When a turn
 * ends that way, the composer offers the options the reply lists, or Yes and
 * No, and a tap sends the choice as the next message.
 *
 * Shown by `ui/ReplyChoices.tsx` above the composer in `SessionPane.tsx`.
 * Sibling: a question asked with the tool is drawn by the harness's own
 * question form (`providers/claude/claude.ts` AskUserQuestion) and is not
 * this.
 */

export type ReplyQuestion = { question: string; choices: string[] };

/** A line that offers one option: "A) …", "1. …", "- …", "**B:** …". */
const OPTION = /^\s*(?:[-*•]|\(?(?:[A-Ha-h]|[1-9])[).:]|\*\*(?:[A-Ha-h]|[1-9])[).:]?\*\*[:.]?)\s+(.+?)\s*$/;
/** The longest a choice may be to still fit on a button. */
const MAX_CHOICE = 80;
const MAX_CHOICES = 6;

function clean(option: string): string {
  return option.replace(/\*\*/g, "").replace(/`/g, "").replace(/\s+/g, " ").trim();
}

/**
 * The question a reply ends with and its choices, or null when it does not end
 * by asking. The question is the reply's last sentence ending in "?"; the
 * choices are the option lines in the paragraph just before it or after it,
 * else Yes and No.
 */
export function replyQuestion(text: string): ReplyQuestion | null {
  const lines = text.replace(/\r/g, "").split("\n").map((line) => line.trimEnd());
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
  if (!lines.length) return null;

  // The question is the last line, or the line just before a trailing option list.
  let end = lines.length - 1;
  const trailing: string[] = [];
  while (end >= 0 && OPTION.test(lines[end]!)) {
    trailing.unshift(lines[end]!);
    end -= 1;
  }
  while (end >= 0 && !lines[end]!.trim()) end -= 1;
  const last = (lines[end] ?? "").trim();
  if (!last.endsWith("?")) return null;
  const sentences = last.split(/(?<=[.!?])\s+/);
  const question = clean(sentences[sentences.length - 1] ?? last);
  if (question.length < 3) return null;

  let options = trailing;
  if (!options.length) {
    // An option list in the paragraph right above the question.
    let i = end - 1;
    while (i >= 0 && !lines[i]!.trim()) i -= 1;
    const above: string[] = [];
    while (i >= 0 && OPTION.test(lines[i]!)) {
      above.unshift(lines[i]!);
      i -= 1;
    }
    options = above;
  }
  const choices = options
    .map((line) => clean(OPTION.exec(line)?.[1] ?? ""))
    .filter((choice) => choice.length > 0 && choice.length <= MAX_CHOICE)
    .slice(0, MAX_CHOICES);
  return { question, choices: choices.length >= 2 ? choices : ["Yes", "No"] };
}

/**
 * The question to offer in `session` now: its turn is over, its last block is
 * the agent's reply, and that reply ends by asking.
 */
export function pendingReplyQuestion(session: Pick<Session, "busy" | "blocks">): ReplyQuestion | null {
  if (session.busy) return null;
  const last = session.blocks[session.blocks.length - 1];
  if (!last || last.role !== "assistant" || typeof last.text !== "string") return null;
  return replyQuestion(last.text);
}
