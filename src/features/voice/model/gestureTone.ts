// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { MOMENT_CLIPS, momentForReply, type Moment } from "./gestures";

/*
 * What a sentence being said calls for, by its tone (the owner, 2026-11-05: the
 * character stood in one pose through a whole chat and through the news, and a
 * market crash got the same pose as anything else). `momentForReply` (gestures.ts)
 * knows the moments of a coding chat: done, no, hello, bye, a laugh. News and talk
 * have more: a death, a crash, a win, a wedding, a surprise, a thought, an explanation.
 * They are read from the words of the sentence alone, in code, so any model's reply
 * works, with no tag asked of it.
 *
 * The clips are the 24 Watchman ships (src-tauri/resources/voice/clips/), by name; a
 * character without one of them is given the clip its moment falls back to
 * (ui/avatar/vrmGestures.ts). Called per sentence by clipSounds.ts `sentenceGesture`
 * (readAloud.ts `announceSpoken`), and for a reply's first sentence by `replyLeadIn`.
 */

export type Tone = "grief" | "serious" | "good" | "party" | "surprised" | "ponder" | "explain";

/** Each tone's clips, by file name (without .vrma): taken in turn, none twice running (clipSounds.ts `pick`). */
export const TONE_CLIPS: Record<Tone, readonly string[]> = {
  // A death or a loss: a bow of respect, then still.
  grief: ["bow", "waiting"],
  // Bad news, a market crash, a disaster: a shake of the head, a worried thought.
  serious: ["shake_no", "thinking_left_hand"],
  // A win, a record, a rally.
  good: ["clap", "cheer_jump", "victory", "victory_with_both_hands"],
  // A wedding, a birthday, a festival: the same dances as a celebration.
  party: MOMENT_CLIPS.celebrate,
  // Wow: caught off guard.
  surprised: ["shrug", "finger_shot"],
  // Turning something over.
  ponder: ["thinking", "thinking_left_hand", "waiting", "thinking_casualty_pose", "thinking_deep_pose", "thinking_what_to_tell_pose"],
  // Laying something out: a reason, an example, a step.
  explain: ["nod_yes", "thinking", "thinking_left_hand"],
};

/** A death or a loss. A process that "died" is a coding matter, not grief. */
const GRIEF =
  /\b(died|dies|dying|death|deaths|dead|killed|kills|passed away|funeral|mourn(s|ed|ing)?|condolences?|tragedy|tragic|tragically|fatal(ly)?|fatalities|casualties|victims?|massacre)\b/i;
const NOT_GRIEF = /\b(process|service|server|thread|worker|connection|daemon|tests?|build|job|session|pid|port|code|link|letter|lock)\b/i;

/** Bad news: a crash, a collapse, a disaster. A crash that was fixed is good news, not bad. */
const SERIOUS =
  /\b(crash(ed|es|ing)?|plunge[sd]?|plunging|plummet(s|ed|ing)?|tumble[sd]?|tumbling|collaps(e|es|ed|ing)|slump(s|ed|ing)?|sell-?off|bloodbath|meltdown|recession|crisis|catastroph(e|ic)|disasters?|devastat(ed|ing|ion)|bankrupt(cy)?|layoffs?|outbreak|explosion|earthquake|wildfires?|floods?|flooding|terror(ist|ism)?|shooting|hostages?|hacked|breach(ed)?|outage|worst|alarming|grim|billions? (wiped|lost))\b/i;
const NOT_SERIOUS = /\b(fix(ed|es)?|resolv(ed|es)?|no longer|prevent(s|ed)?|avoid(s|ed)?|handle[sd]?|recover(s|ed)?|can(?:'|’)?t crash)\b/i;

const PARTY =
  /\b(wedding|weddings|married|marriage|engaged|engagement|newborn|baby (girl|boy)|birthday|anniversary|graduat(es|ed|ion)|festival|diwali|party|celebrat(es|ed|ing|ion))\b/i;
const GOOD =
  /\b(wins?|won|winning|winners?|victory|victorious|champions?|championship|trophy|medal|record[- ]high|all-time high|soars?|soared|surges?|surged|rall(y|ies|ied)|boom(s|ed|ing)?|breakthrough|promoted|promotion|awarded|prize)\b/i;
const SURPRISED =
  /\b(wow|whoa|woah|oh my|unbelievable|incredible|astonishing|astounding|stunning|shocking|can(?:'|’)?t believe|surprising(ly)?|unexpected(ly)?|out of nowhere)\b/i;
const PONDER = /\b(let me think|hmm+|i wonder|it depends|on the other hand|weigh(ing)?|consider(ing)?|trade-?offs?|puzzling|mysterious)\b/i;
const EXPLAIN =
  /\b(because|for example|for instance|in other words|here(?:'|’)?s how|here is how|the reason|that means|which means|first(ly)?|second(ly)?|third(ly)?|finally|basically|essentially|in short|to summari[sz]e|step (one|two|three|\d+)|so that)\b/i;

/** Grief or bad news: said first, so such news is never met with a wave or a nod. */
export function graveTone(text: string): "grief" | "serious" | null {
  if (GRIEF.test(text) && !NOT_GRIEF.test(text)) return "grief";
  if (SERIOUS.test(text) && !NOT_SERIOUS.test(text)) return "serious";
  return null;
}

/** A party, good news or a surprise: the tones that outrank the plain moments of a chat. */
export function brightTone(text: string): "party" | "good" | "surprised" | null {
  if (PARTY.test(text)) return "party";
  if (GOOD.test(text)) return "good";
  if (SURPRISED.test(text)) return "surprised";
  return null;
}

/** A thought or an explanation: the weakest, so only a sentence that calls for nothing else. */
export function plainTone(text: string): "ponder" | "explain" | null {
  if (PONDER.test(text)) return "ponder";
  if (EXPLAIN.test(text)) return "explain";
  return null;
}

/** What a sentence calls for: a tone, or one of a chat's moments, or nothing. */
export type Call = { kind: "tone"; tone: Tone } | { kind: "moment"; moment: Moment };

/**
 * What `text` calls for. Grief and bad news first; then a party, good news or a
 * surprise; then the moments of a chat (done, no, hello, bye, a laugh: gestures.ts
 * `momentForReply`); then a thought or an explanation. Null: the character stays in its
 * automatic animations until a sentence that calls for something.
 */
export function callFor(text: string): Call | null {
  const grave = graveTone(text);
  if (grave) return { kind: "tone", tone: grave };
  const bright = brightTone(text);
  if (bright) return { kind: "tone", tone: bright };
  const moment = momentForReply(text);
  if (moment) return { kind: "moment", moment };
  const plain = plainTone(text);
  return plain ? { kind: "tone", tone: plain } : null;
}
