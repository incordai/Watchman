// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type {
  PromptOrigin,
  PromptPart,
} from "../../../integrations/harness/core/types";

/*
 * WHO WROTE A PROMPT (the owner, 2026-11-12): what Watchman sends an agent on its own, a
 * compaction, a hand-off, the memory packet in front of the owner's words, a continue, an
 * orchestration's turn, must never be taken into memory as if the owner wrote it. Every write
 * to an agent carries its origin to the session event log (`src-tauri/src/session_events.rs`),
 * which keeps it beside the line so memory drops those by the mark, not by how they read.
 * A write that says nothing is automated: unknown is never the owner.
 */

/** Used by a sender that did not say who wrote the prompt. */
export const UNMARKED_ORIGIN: PromptOrigin = "automated:unmarked";

/** What a submission's options say about who wrote its words. */
export function submitOrigin(options?: {
  origin?: PromptOrigin;
  managed?: boolean;
  ciRepair?: unknown;
  agentPrompt?: string;
}): PromptOrigin {
  // The text the agent gets in place of what the owner typed (the commit pill) is Watchman's.
  if (options?.agentPrompt) return "automated:ui_action";
  if (options?.origin) return options.origin;
  if (options?.managed) return "automated:orchestration";
  if (options?.ciRepair) return "automated:ci_repair";
  return UNMARKED_ORIGIN;
}

/** What a sender that composes its own text tells the send path about who wrote it. */
export type PromptMark = { origin: PromptOrigin; ownerWords?: string };

/**
 * The mark for something the engine's cards decided (`OwnerCard.decidedBy`): the owner's
 * own decision is the owner's, the proxy's is the proxy's, and a decision nobody named is
 * Watchman's relay of it. `words` is the part of the text that states the decision.
 */
export function decidedMark(decidedBy: string, words?: string): PromptMark {
  const origin: PromptOrigin =
    decidedBy === "owner" ? "owner" : decidedBy === "proxy" ? "proxy" : "automated:approval";
  return { origin, ...(words ? { ownerWords: words } : {}) };
}

type Tail = { start: number; origin: PromptOrigin };

/**
 * The parts of the text of one turn Watchman is sending.
 *
 * `words` is the prompt's own text as it appears in `text`, written by `origin`. What comes
 * before it is the memory block (`head`, `headLength` characters) and any template around the
 * words; what was added after is each tail, from its `start`. Everything but the words is
 * Watchman's. Words the owner wrote that cannot be found in the text (it was rewritten on the
 * way) are not claimed: the whole write is automated.
 */
export function promptParts(input: {
  text: string;
  origin: PromptOrigin;
  words: string;
  headLength: number;
  head: PromptOrigin;
  tails: readonly Tail[];
}): PromptPart[] {
  const { text, origin, words } = input;
  const headLength = Math.min(Math.max(input.headLength, 0), text.length);
  const tails = [...input.tails]
    .filter((tail) => tail.start >= headLength && tail.start <= text.length)
    .sort((a, b) => a.start - b.start);
  const bodyEnd = tails[0]?.start ?? text.length;

  const cuts: Array<{ origin: PromptOrigin; start: number; end: number }> = [
    { origin: input.head, start: 0, end: headLength },
  ];
  const wordsAt = words.trim() ? text.indexOf(words, headLength) : -1;
  // The owner's words and the proxy's, which speaks as the owner, are cut out from what
  // Watchman wrote around them; anything else is one hand's from end to end.
  if (origin === "owner" || origin === "proxy") {
    if (wordsAt < 0 || wordsAt + words.length > bodyEnd) {
      return [{ origin: "automated:unmarked" }];
    }
    cuts.push(
      { origin: "automated:prompt_template", start: headLength, end: wordsAt },
      { origin, start: wordsAt, end: wordsAt + words.length },
      {
        origin: "automated:prompt_template",
        start: wordsAt + words.length,
        end: bodyEnd,
      },
    );
  } else {
    cuts.push({ origin, start: headLength, end: bodyEnd });
  }
  tails.forEach((tail, index) => {
    cuts.push({
      origin: tail.origin,
      start: tail.start,
      end: tails[index + 1]?.start ?? text.length,
    });
  });

  const parts = cuts
    .filter((cut) => cut.end > cut.start)
    .map((cut) => ({ origin: cut.origin, text: text.slice(cut.start, cut.end) }));
  // One hand wrote all of it: the line itself is the record, and the text need not travel twice.
  return parts.length <= 1 ? [{ origin: parts[0]?.origin ?? origin }] : parts;
}
