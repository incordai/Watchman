// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * What is done in code to Incord Mini's reply, because a small model does not
 * obey a prompt (the owner, 2026-11-05, on a real chat: asked "What is the
 * news today?" it said its whole first reply again, word for word, then offered
 * to check "the latest updates"; it also claims to have searched and to have
 * saved to memory, and it has no tools at all). Skills are code, not prompts:
 *
 * - `cleanLocalReply` cuts what the reply repeats of an earlier reply of the
 *   chat, and every sentence that claims an action no tool of Mini's could do.
 * - `localCannot` answers a request to search or save in code, truthfully.
 *
 * The copy filter in `chatPrompt.ts` plainChatTurns cannot catch this: it
 * compares two STORED replies whole (`COPY_SIMILARITY`) to leave them out of
 * the history, while here the NEW reply begins with an old one and goes on
 * (its similarity to the old one is far under that threshold).
 */

/** A reply sentence this short is never cut for repeating an earlier one ("Yes." "Hello, Ravi!" are said again and again). */
const SENTENCE_MIN_CHARS = 20;
/** The least a leading repeat must be to be cut at all. */
const PREFIX_MIN_CHARS = 8;

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();

/** Sentences, keeping their end marks; a line break ends one too. */
function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?।])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Claims of an action Incord Mini cannot take (it has no tools: it cannot
 * search, save, remember across chats, set anything or open anything).
 */
const CLAIM = new RegExp(
  [
    String.raw`\bI(?:'ve| have)?\s+(?:just\s+|now\s+|already\s+)?(?:saved|stored|added|noted|remembered|recorded|logged|bookmarked|updated|created|scheduled|booked|ordered|sent|opened|set|searched|looked|checked|found|fetched|browsed|googled|pulled)\b`,
    String.raw`\bI(?:'m| am)\s+(?:now\s+|currently\s+)?(?:searching|looking|saving|checking|adding|fetching|browsing|noting|remembering)\b`,
    String.raw`\bI(?:'ll| will)\s+(?:now\s+|go\s+and\s+)?(?:search|look(?:\s+up)?|save|check|add|remember|note|fetch|browse|set|schedule|book|send)\b`,
    String.raw`\b(?:saved|stored|added|noted)\s+(?:it\s+|this\s+|that\s+)?(?:to|in|into)\s+(?:your\s+|my\s+)?(?:memory|notes|list|calendar|reminders)\b`,
    String.raw`\blet me\s+(?:search|look|check|save|add|fetch|find)\b`,
  ].join("|"),
  "i",
);

/** What stands where a claimed action was cut: what is true of Incord Mini. */
export const NO_TOOLS_NOTE = "(I have no tools, so I did not search, save or do anything else: I can only answer in this chat.)";

/** Said when nothing new is left of a reply, even after asking again without the chat. */
export const NO_NEW_ANSWER = "Incord Mini could not give a new answer to that. Try asking it another way.";

export type CleanedReply = {
  text: string;
  /** Sentences cut for repeating an earlier reply. */
  copied: number;
  /** Sentences cut for claiming an action. */
  claims: number;
};

/**
 * The reply without what it repeats of `earlier` replies and without claimed
 * actions. A leading run of sentences that is the start of an earlier reply goes
 * whole (however short, from `PREFIX_MIN_CHARS`); after it, any sentence of
 * `SENTENCE_MIN_CHARS` or more that an earlier reply holds. Empty text means
 * nothing was left.
 */
export function cleanLocalReply(reply: string, earlier: readonly string[]): CleanedReply {
  let parts = sentences(reply);
  const before = parts.length;
  const earlierPlain = earlier.map(plain).filter(Boolean);

  // A leading repeat: the longest run of leading sentences that opens an earlier
  // reply, cut again while the reply still begins with one (said twice over).
  for (let lead = 1; lead > 0; ) {
    lead = 0;
    for (const old of earlierPlain) {
      let acc = "";
      let i = 0;
      while (i < parts.length) {
        const next = `${acc} ${plain(parts[i]!)}`.trim();
        if (!old.startsWith(next)) break;
        acc = next;
        i++;
      }
      if (acc.length >= PREFIX_MIN_CHARS && i > lead) lead = i;
    }
    parts = parts.slice(lead);
  }
  // The rest: a sentence long enough to be said again only on purpose.
  parts = parts.filter((s) => {
    const p = plain(s);
    return p.length < SENTENCE_MIN_CHARS || !earlierPlain.some((old) => old.includes(p));
  });
  const copied = before - parts.length;

  const kept = parts.filter((s) => !CLAIM.test(s));
  const claims = parts.length - kept.length;
  // Nothing cut: the reply as written (its lists and code keep their lines).
  if (!copied && !claims) return { text: reply.trim(), copied, claims };
  const text = kept.join("\n\n").trim();
  return { text: claims && text ? `${text}\n\n${NO_TOOLS_NOTE}` : claims ? NO_TOOLS_NOTE : text, copied, claims };
}

// A request to search or to save, as an order ("search for…", "can you save this"), not a mention of either.
const SEARCH_ORDER = /^\s*(?:(?:please|pls|can you|could you|will you|just)\s+)*(?:search|google|look up|browse|find (?:online|on the web))\b/i;
const SAVE_ORDER =
  /^\s*(?:(?:please|pls|can you|could you|will you|just)\s+)*(?:save|remember|remind me|note down|bookmark|add (?:this|that|it)?\s*(?:to|in)\b)|\b(?:and|then)\s+(?:please\s+)?(?:save|remember|note down)\b/i;

/**
 * Incord Mini's answer to a request to search or save, in code: it can do
 * neither, and the answer says what can. Null for any other message.
 */
export function localCannot(message: string): string | null {
  const search = SEARCH_ORDER.test(message);
  const save = SAVE_ORDER.test(message);
  if (!search && !save) return null;
  const what = search && save ? "search or save" : search ? "search the web" : "save or remember things";
  const instead = search
    ? "Pick Claude, Codex or agy in the model list to search the web."
    : "Watchman saves your chats to memory by itself; I do not do it.";
  return `I'm Incord Mini and I only answer in this chat, so I can't ${what}. ${instead}`;
}
