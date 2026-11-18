// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Session } from "./session";

/*
 * A decision an agent asked in prose, offered as buttons (issue 31). Agents
 * are told to ask with their question tool, which opens a card the owner,
 * their console and their proxy can all answer; a reply that still asks in
 * prose raised no card and was easy to miss. When a turn ends that way, the
 * question and the options the reply lists become a decision card the proxy
 * or the owner answers (`src/app/model/replyAsks.ts`).
 *
 * What counts as asking (the owner, 2026-11-14, from ten real questions of a poll session: none
 * ended on a bare "?" line, so none got a card): the reply's last paragraphs hold a question, and
 * after it only what goes with a question: the options as lines, "For example: …", "Or …", "If you
 * have no preference, I'll go with …", "Tell me what to add". A question followed by anything else
 * ("Is it fast? Yes, 3 ms.") is rhetorical, and so is "Does that make sense?".
 *
 * Sibling: a question asked with the tool is drawn by the harness's own
 * question form (`providers/claude/claude.ts` AskUserQuestion) and by a card
 * with the same form (`sessions/ui/ApprovalToasts.tsx`); it is not this.
 */

/** `suggested` is the choice the agent said it would take with no answer, one of `choices`. */
export type ReplyQuestion = { question: string; choices: string[]; suggested?: string };

/** A line that offers one option: "A) …", "1. …", "- …", "**B:** …". */
const OPTION = /^\s*(?:[-*•]|\(?(?:[A-Ha-h]|[1-9])[).:]|\*\*(?:[A-Ha-h]|[1-9])[).:]?\*\*[:.]?)\s+(.+?)\s*$/;
/** The longest a choice may be to still fit on a button. */
const MAX_CHOICE = 80;
const MAX_CHOICES = 6;
/** How many of the reply's last paragraphs are read for the question and what goes with it. */
const PARAGRAPHS_READ = 3;
/** For a question with no options to offer: the agent picks, as it said it would. */
const YOU_DECIDE = "You decide";

/** What a question that is not a decision looks like. */
const NOT_A_DECISION =
  /\b(?:let me know|feel free|make sense|any (?:other |further )?questions|anything else|sound(?:s)? good|does that help|hope (?:this|that)|is that (?:ok|okay|clear|right|fine)|that okay)\b/i;

/** The sentences that may follow a question and still belong to it. */
const TAIL: readonly RegExp[] = [
  /^(?:for example|for instance|e\.?g\.?|such as|options?|choices?)\b/i,
  /^(?:or|otherwise|alternatively)\b/i,
  /^if you\b[^.]*\b(?:no preference|not sure|unsure|undecided|don'?t (?:mind|care|know|have a preference|have a view)|have no (?:preference|idea|opinion|view))\b/i,
  /^i(?:'ll| will| would|'d)\b[^.]*\b(?:go with|default to|assume|use|pick|choose|start with|take)\b/i,
  /^(?:by default|my default|the default|default)\b/i,
  /^(?:tell|let) me\b(?![^.]*\bif\b)/i,
  /^i also (?:need|want) to know\b/i,
  /^please (?:tell|say|choose|pick|answer|reply)\b/i,
];
/** The introduction of an inline list of options. */
const EXAMPLE = /^(?:for example|for instance|e\.?g\.?|such as|options?|choices?)\b[:,]?\s*/i;
/** What the agent says it will do with no answer. */
const DEFAULT_IS = /\bi(?:'ll| will)\s+(?:go with|default to|use|pick|choose|assume|start with|take)\s+([^.;]+?)\s*(?:[.;]|$)/i;
/** A question that is a yes or no. */
const YES_NO = /^(?:is|are|was|were|do|does|did|can|could|should|shall|will|would|may|might|have|has|had|want|need)\b/i;
/** A question that picks among things. */
const PICKS = /\b(?:which|what|pick|choose|prefer|option|options|approach|one)\b/i;

function clean(text: string): string {
  return text.replace(/\*\*|__/g, "").replace(/`/g, "").replace(/\s+/g, " ").trim();
}

/** A sentence per item; "e.g." and its kind do not end one, and a lowercase word after a "?" does not start one. */
function sentences(text: string): string[] {
  const kept = text.replace(/\b(?:e\.g|i\.e|etc|vs)\./gi, (found) => found.replace(/\./g, "\u0000"));
  return kept
    .split(/(?<=[.!?]["”')]?)\s+(?=[A-Z0-9"“'(])/)
    .map((sentence) => sentence.replace(/\u0000/g, ".").trim())
    .filter(Boolean);
}

const asks = (sentence: string) => /\?["”')\]]*$/.test(sentence) && !NOT_A_DECISION.test(sentence);
const isTail = (sentence: string) => TAIL.some((pattern) => pattern.test(sentence));

/** A phrase as a button's words: its trailing stops off, and cut to its first clause when it is too long. */
function shorten(phrase: string): string {
  const trimmed = phrase.replace(/[\s;,.]+$/, "").trim();
  if (trimmed.length <= MAX_CHOICE) return trimmed;
  const sentence = sentences(trimmed)[0] ?? trimmed;
  for (const part of [sentence, ...sentence.split(/,\s+|\s+[—–-]\s+|:\s+/)]) {
    const cut = part.replace(/[\s;,.]+$/, "").trim();
    if (cut.length >= 8 && cut.length <= MAX_CHOICE) return cut;
  }
  return "";
}

/** An option line's button: a line of several sentences is its first ("**Rate each friend.** Everyone gives…"). */
function optionLabel(line: string): string {
  const text = clean(OPTION.exec(line)?.[1] ?? "");
  const said = sentences(text);
  return shorten(said.length > 1 ? said[0]! : text);
}

/** "For example: A, or B" and "Or C" after it, as the alternatives they list; none unless there are two or more. */
function alternatives(tail: readonly string[]): string[] {
  const start = tail.findIndex((sentence) => EXAMPLE.test(sentence));
  if (start < 0) return [];
  const parts = [tail[start]!.replace(EXAMPLE, "")];
  for (const sentence of tail.slice(start + 1)) {
    const more = /^or\s+(.*)$/i.exec(sentence);
    if (!more) break;
    parts.push(more[1]!);
  }
  const found = parts
    .flatMap((part) => part.split(/;\s*|,\s+or\s+/i))
    .map(shorten)
    .filter(Boolean);
  return found.length >= 2 ? found : [];
}

/** The question without its label ("Next question: …", "And …"), as a sentence. */
function plainQuestion(text: string): string {
  const unlabelled = text
    .replace(/^(?:(?:first|next|last|final|one more|another|second|third)\b[^:?]{0,40}\bquestions?\b[^:?]{0,40}|question)\s*:\s*/i, "")
    .replace(/^(?:and|also|so|now)\b[,\s]+/i, "");
  return unlabelled.charAt(0).toUpperCase() + unlabelled.slice(1);
}

type Found = { question: string; tail: string[]; options: string[]; at: number };

/**
 * The last question among `lines`, with what follows it: its sentences that go with a question, and
 * its option lines. Null when the last line that says anything is not that.
 */
function lastQuestion(lines: readonly string[]): Found | null {
  const tail: string[] = [];
  const options: string[] = [];
  for (let at = lines.length - 1; at >= 0; at -= 1) {
    const line = lines[at]!;
    if (OPTION.test(line)) {
      options.unshift(line);
      continue;
    }
    const said = sentences(clean(line));
    const lastAsk = said.map(asks).lastIndexOf(true);
    if (lastAsk < 0) {
      if (said.length && said.every(isTail)) {
        tail.unshift(...said);
        continue;
      }
      return null;
    }
    const after = said.slice(lastAsk + 1);
    if (!after.every(isTail)) return null;
    let first = lastAsk;
    while (first > 0 && asks(said[first - 1]!)) first -= 1;
    return { question: plainQuestion(said.slice(first, lastAsk + 1).join(" ")), tail: [...after, ...tail], options, at };
  }
  return null;
}

/**
 * The question a reply ends with and its choices, or null when it does not end
 * by asking. The choices are, in turn: the option lines after the question, those
 * in the paragraph above it when it picks among them, the alternatives of its
 * "For example: A, or B", Yes and No for a yes-or-no question, else "You decide";
 * what the agent said it would do with no answer is the suggested one.
 */
export function replyQuestion(text: string): ReplyQuestion | null {
  const paragraphs = text
    .replace(/\r/g, "")
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.split("\n").map((line) => line.trimEnd()).filter((line) => line.trim()))
    .filter((lines) => lines.length);
  const lines = paragraphs.slice(-PARAGRAPHS_READ).flat();
  const found = lastQuestion(lines);
  if (!found || found.question.length < 3) return null;

  let options = found.options;
  if (!options.length && PICKS.test(found.question)) {
    // The list in the lines right above the question.
    for (let i = found.at - 1; i >= 0 && OPTION.test(lines[i]!); i -= 1) options = [lines[i]!, ...options];
    if (options.length < 2) options = [];
  }
  let choices = options.map(optionLabel).filter(Boolean).slice(0, MAX_CHOICES);
  if (choices.length < 2) choices = alternatives(found.tail).slice(0, MAX_CHOICES);
  if (choices.length < 2) {
    choices = YES_NO.test(found.question) && !/\bor\b/i.test(found.question) ? ["Yes", "No"] : [];
  }

  const said = DEFAULT_IS.exec(found.tail.join(" "))?.[1];
  const wanted = said ? shorten(clean(said)) : "";
  let suggested: string | undefined;
  if (wanted) {
    const same = choices.find(
      (choice) => choice.toLowerCase().includes(wanted.toLowerCase()) || wanted.toLowerCase().includes(choice.toLowerCase()),
    );
    suggested = same ?? wanted;
    if (!same) choices = [wanted, ...choices].slice(0, MAX_CHOICES);
  }
  if (!choices.length) choices = [YOU_DECIDE];
  return suggested ? { question: found.question, choices, suggested } : { question: found.question, choices };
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
