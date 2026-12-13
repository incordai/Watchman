// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import nlp from "compromise/two";

/*
 * Agent replies are written to be read: code, tables, links and markdown
 * marks. Spoken, those are noise. This turns a reply into sentences a voice
 * can say, without a model.
 */

/** What may be a path to a file with an extension: `shortenPaths` decides. */
const FILE_PATH = /(?<![\w.@:/\\-])((?:[A-Za-z]:)?[\\/]?)((?:[\w.@~-]+[\\/])+)([\w.@-]*\.[A-Za-z0-9]{1,8})(?![\w/\\])/g;

/**
 * A folder in a path has no dot but a leading one and is not a number, or
 * `3.5/4.5` and `Node.js/Express.js` read as paths and lost their first part.
 */
const isFolder = (part: string) =>
  part === "." || part === ".." || part === "~" || (/^\.?[\w@-]+$/.test(part) && !/^\d+$/.test(part));

/** Each real path to a file, by its file name alone: spoken, only that matters. */
function shortenPaths(text: string): string {
  return text.replace(FILE_PATH, (whole: string, _root: string, folders: string, file: string) =>
    folders.split(/[\\/]/).filter(Boolean).every(isFolder) ? file : whole,
  );
}

const PATH_LIKE = /(?<![\w.@:/\\-])(?:[A-Za-z]:)?[~.\w@-]*(?:[\\/][\w.@-]+)+[\\/]?/g;

/**
 * Each path in `text` as its words, with no slash or backslash to read out:
 * `/etc/app.conf` as "etc app.conf", `C:\repo\main.rs` as "C drive repo main.rs".
 * A path whole, so `speak`'s `sayableText` finds none to shorten. Called by
 * readAloud.ts `readApprovalAloud`: an approval must say what will change.
 */
export function pathsAsWords(text: string): string {
  return text.replace(PATH_LIKE, (path) => {
    const drive = /^([A-Za-z]):[\\/]/.exec(path)?.[1];
    const parts = path.split(/[\\/]/).filter(Boolean);
    if (drive) parts.shift();
    const absolute = !!drive || /^[\\/~]|^\.{1,2}[\\/]/.test(path);
    const file = parts[parts.length - 1] ?? "";
    if (!absolute && !(file.includes(".") && parts.slice(0, -1).every(isFolder))) return path;
    const words = parts.filter((part) => part !== "." && part !== ".." && part !== "~");
    return [...(drive ? [`${drive} drive`] : []), ...words].join(" ");
  });
}

/** Words in `text`: letters and digits in runs, so marks and brackets count for none. */
const wordsIn = (text: string): string[] => text.match(/[\p{L}\p{N}]+/gu) ?? [];
/** Text compared as it is heard: case, marks and spacing do not tell two readings apart. */
export const heardAs = (text: string): string => wordsIn(text.toLowerCase()).join(" ");

/** A markdown link, an angle-bracket address, or a bare address, in the order they come. */
const ANY_LINK =
  /\[([^\]]*)\]\(([^)]*)\)|<(https?:\/\/[^>\s]+)>|(https?:\/\/[^\s<>]*[^\s<>.,;:!?)\]]|\bwww\.[^\s<>]*[^\s<>.,;:!?)\]])/g;
const looksLikeAddress = (text: string) => /^(?:https?:\/\/|www\.)|:\/\//i.test(text.trim());
/** Words before a link at the end of a sentence that make the sentence complete without it. */
const NEWS_WORDS = 3;
/** A word that cannot end a sentence: it points at what follows ("logs are at", "see", "here:"). */
const LEAD_INS = new Set(
  "at on in to from via by for with of into onto is are was see visit open check read here there and or as".split(" "),
);

/** Whether `before`, the words ahead of an address or link ending the sentence, say enough without it. */
function completeWithoutLink(before: string): boolean {
  const words = wordsIn(before);
  return words.length >= NEWS_WORDS && !/:\s*$/.test(before) && !LEAD_INS.has(words[words.length - 1].toLowerCase());
}
/** A line that starts a new item or heading: what it says is not the rest of the line before it. */
const STARTS_ITEM = /^\s*(?:[-*+]|\d+[.)]|#{1,6})\s+/;

/**
 * One line with its links turned into what a voice should say (the owner,
 * 2026-11-05: it read the news and then the link's own label, "News from India",
 * and whole addresses). The prose says the news, so a link's label and address
 * are not said again:
 *   - a link at the END of the line, after words, goes (the sentence is complete without it);
 *   - a line that is nothing but a link says its label once, because the story would
 *     otherwise be skipped, but not when the line before it already said words
 *     (`continues`: "Read more" under a headline);
 *   - a link in the MIDDLE of a sentence keeps its label as words, which the sentence
 *     needs, unless the sentence already says them; an address there is "a link".
 */
function linksInLine(line: string, continues: boolean): { text: string; said: boolean } {
  const pieces: string[] = [];
  const links: { at: number; label: string; address: boolean }[] = [];
  let last = 0;
  for (const match of line.matchAll(ANY_LINK)) {
    pieces.push(line.slice(last, match.index));
    const label = match[1] ?? "";
    links.push({ at: pieces.length, label, address: match[1] === undefined || looksLikeAddress(label) || !wordsIn(label).length });
    last = match.index + match[0].length;
  }
  pieces.push(line.slice(last));
  if (!links.length) return { text: line, said: wordsIn(line.replace(STARTS_ITEM, "")).length > 0 };

  // A list number or heading mark in front is not a word of the sentence.
  const countable = pieces.map((piece, i) => (i === 0 ? piece.replace(STARTS_ITEM, "") : piece));
  const proseWords = (from: number, to: number) => wordsIn(countable.slice(from, to).join(" ")).length;
  const inLine = heardAs(countable.join(" "));
  const spokenAt = new Map<number, string>();
  if (proseWords(0, pieces.length) === 0) {
    // Nothing but links: the first one's label, once, unless the line above already said the news.
    const first = links.find((link) => !link.address);
    if (first && !continues) spokenAt.set(first.at, first.label.trim());
  } else {
    for (const link of links) {
      const after = proseWords(link.at, pieces.length);
      // At the end of a sentence that says something: the prose is the news. A short
      // lead-in ("See ...") has nothing without it, so it keeps what the link is.
      if (after === 0 && completeWithoutLink(countable.slice(0, link.at).join(" "))) continue;
      if (link.address) spokenAt.set(link.at, "a link");
      else if (!` ${inLine} `.includes(` ${heardAs(link.label)} `)) spokenAt.set(link.at, link.label.trim());
    }
  }
  let text = pieces[0];
  links.forEach((link, i) => {
    text += (spokenAt.get(link.at) ?? "") + pieces[i + 1];
  });
  text = text
    .replace(/\(\s*\)|\[\s*\]/g, "") // brackets a dropped link left empty
    .replace(/\s{2,}/g, " ")
    .replace(/[\s—–\-:|·•,;(]+$/, "") // a dash or colon that led into the link
    .trim();
  // A list number or dash with nothing left after it is no line at all.
  if (!wordsIn(text.replace(/^\s*(?:[-*+]|\d+[.)]|#{1,6})\s*/, "")).length) return { text: "", said: false };
  return { text, said: true };
}

/**
 * `markdown` with its links dealt with, line by line (`linksInLine`). `afterProse`:
 * the text before this (the same paragraph, a sentence or line already said) said
 * words, so a link alone on its first line is a label of what was said.
 */
function withoutLinks(markdown: string, afterProse: boolean): string {
  let continuing = afterProse;
  return markdown
    .split("\n")
    .map((line) => {
      if (!line.trim()) {
        continuing = false;
        return line;
      }
      const out = linksInLine(line, continuing && !STARTS_ITEM.test(line));
      // A line that said nothing (a link dropped) leaves the paragraph as it was.
      if (out.said) continuing = true;
      return out.text;
    })
    .join("\n");
}

export interface SpeakableOptions {
  /**
   * Keep paths whole, not shortened to a file name: an approval names exactly
   * what will run or change, and `hosts` alone would hide what is being approved.
   * `pathsAsWords` then says them without their slashes.
   */
  keepPaths?: boolean;
  /**
   * The text goes on from words already said (a sentence cut from a line, a line
   * under one): a link standing alone is then only the label of that, not said.
   * Passed by sentenceStream.ts, which cuts a reply into sentences as they come.
   */
  afterProse?: boolean;
}

/**
 * Standalone Markdown headings (`# Title`, `## Subheading`) and standalone bold-only
 * title lines (`**Markets & Crypto**`, `**Bitcoin ETFs:**`) are visual layout —
 * a human talking aloud skips headings and speaks only the prose inside them
 * (the owner, 2026-12-04: "the voice should not read headings, it should only use
 * what is within the headings, same as humans talk").
 */
const MD_HEADING_LINE = /^\s{0,3}#{1,6}\s+.*$/;
const BOLD_HEADING_LINE = /^\s*(?:\*\*|__)[^*_\n.!?]{1,90}(?:\*\*|__)\s*:?\s*$/;

/** True when a line is a visual-only heading (Markdown `#` or standalone bold title) that voice skips. */
export function isSpokenHeadingLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  return MD_HEADING_LINE.test(trimmed) || BOLD_HEADING_LINE.test(trimmed);
}

/** Generic lead-in section labels that sound robotic when read aloud before a complete sentence. */
const GENERIC_SPOKEN_LABELS = new Set([
  "summary",
  "overview",
  "update",
  "updates",
  "highlights",
  "takeaway",
  "takeaways",
  "note",
  "notes",
  "news",
  "markets",
  "crypto",
  "finance",
  "tech",
  "ai",
  "coding",
  "politics",
  "travel",
  "next",
  "tip",
  "idea",
  "ideas",
]);

/**
 * Drop a redundant leading bold/markdown label on a prose line (`**Bitcoin:** Bitcoin ETFs...`
 * or `- **Crypto:** Real-world crypto...`) when the sentence right after it already carries
 * the subject or the label is just a generic section prefix. Keeps labels that are the only
 * mention of the subject.
 */
export function stripRedundantInlineLabel(line: string): string {
  const m = line.match(
    /^(\s*(?:[-*+]|\d+[.)])?\s*)(?:\*\*|__)([^*_\n:]{1,50}?)(?::(?:\*\*|__)\s+|(?:\*\*|__)\s*(?::|—|–|-)\s+)(.+)$/,
  );
  if (!m) return line;
  const [, prefix, rawLabel, body] = m;
  const labelWords = wordsIn(rawLabel.toLowerCase()).filter((w) => w.length >= 2);
  if (!labelWords.length) return `${prefix}${body}`;
  const bodyLeadWords = new Set(wordsIn(body.toLowerCase()).slice(0, 14));
  const repeatsSubject = labelWords.some((w) => w.length >= 3 && bodyLeadWords.has(w));
  const allGeneric = labelWords.every((w) => GENERIC_SPOKEN_LABELS.has(w));
  if (repeatsSubject || allGeneric) {
    return `${prefix}${body}`;
  }
  return line;
}

/**
 * A reply's `Topic:` line, as agents write it (`Topic: voice`, `**Topic:** voice`, `> Topic: voice`): for memory, never
 * said (the owner, 2026-11-19: "the topic is for memory, not for the voice to read"; memoryTopic.ts `withoutReplyTopic`
 * leaves it out of what is shown). Matched on every line, since a reply reaches the voice a piece at a time.
 */
const TOPIC_LINE = /^[\s>#*_`-]*topic[*_`]*\s*:.*$/gim;

/** Inline backtick code spans that look like raw commands, flags, or code expressions rather than a short spoken name. */
function cleanInlineCodeForSpeech(markdown: string): string {
  return markdown.replace(/`([^`\n]+)`/g, (_whole, inner: string) => {
    const trimmed = inner.trim();
    if (!trimmed) return "";
    // Long shell chains / multi-flag commands / complex code expressions are shown on screen, not read aloud.
    const looksLikeShellOrCode =
      /&&|\|\||=>|::|\$\(|[;{}]|\s--[A-Za-z]/.test(trimmed) ||
      (trimmed.length > 42 && /[()[\]|<>=$\\]/.test(trimmed));
    if (looksLikeShellOrCode) return "";
    return trimmed;
  });
}

/**
 * Strip or humanize raw machine IDs (26-char ULIDs, UUIDs, queue tickets, worktree IDs,
 * long hex hashes, and long raw numeric IDs) so the voice never spells out strings like
 * `01M93NM3SY4XFS2ZDS9T11WSD1` or `queued-1796494617-512` aloud (the owner, 2026-12-05).
 */
export function humanizeIdsAndCodeForSpeech(text: string): string {
  const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  const ULID = "(?=[0-9A-Za-z]*\\d)(?=[0-9A-Za-z]*[A-Za-z])[0-9A-Za-z]{20,32}";
  const HEX_TOKEN = "(?=[0-9a-f]*\\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8,}";
  return (
    text
      // Queue tickets (`ticket queued-1796494617-512`, `queued-1796494617-512`) -> "the agent queue"
      .replace(/\b(?:ticket\s+)?queued-\d+(?:-\d+)*\b/gi, "the agent queue")
      // Worktree folder names (`mc-orch-01m93nm3syb8`) -> "the worker workspace"
      .replace(/\bmc-orch-[a-z0-9]{6,}\b/gi, "the worker workspace")
      // Parenthesized machine IDs after a human label (`Task 2 (01M93NM3...)`, `card (b9352f51dbf8)`) -> drop parenthetical
      .replace(
        new RegExp(
          `\\(\\s*(?:(?:task\\s*id|taskId|task_id|run|session|card|ticket)\\s*[:=#]?\\s*)?(?:${UUID}|${ULID}|${HEX_TOKEN}|#?\\d{6,})\\s*\\)`,
          "gi",
        ),
        "",
      )
      // Labeled task / run / session / card IDs -> clean spoken noun phrase
      .replace(new RegExp(`\\b(?:taskId|task_id|task)\\s*[:=#]?\\s*(?:${UUID}|${ULID}|\\d{6,})\\b`, "gi"), "agent task")
      .replace(new RegExp(`\\b(?:orchestration\\s+)?run\\s*[:=#]?\\s*(?:${UUID}|${ULID}|\\d{6,})\\b`, "gi"), "orchestration run")
      .replace(new RegExp(`\\bsession\\s*[:=#]?\\s*(?:${UUID}|${ULID}|\\d{6,})\\b`, "gi"), "agent session")
      .replace(new RegExp(`\\bcard\\s*[:=#]?\\s*(?:${UUID}|${ULID}|${HEX_TOKEN}|\\d{6,})\\b`, "gi"), "card")
      // Standalone UUIDs & ULIDs (avoid doubling if preceded by task/agent/worker/run/session)
      .replace(
        new RegExp(`(\\b(?:task|agent|worker|run|session|card)\\s+)?\\b(?:${UUID}|${ULID})\\b`, "gi"),
        (_m, prefix?: string) => (prefix ? prefix.trimEnd() : "the agent task"),
      )
      // Standalone hex commit/token hashes (8+ hex chars mixing digits & a-f)
      .replace(new RegExp(`\\b${HEX_TOKEN}\\b`, "g"), "")
      // Long unformatted numeric IDs (6+ contiguous digits, never touching currency like $500000 or decimals)
      .replace(/(?<![$£€\d.,])\b\d{6,}\b(?![.,]\d)/g, "")
      // Clean up empty punctuation/double horizontal spaces left behind (preserve line breaks for list stripping)
      .replace(/\(\s*\)|\[\s*\]/g, "")
      .replace(/[ \t]{2,}/g, " ")
  );
}

export function speakableText(markdown: string, options: SpeakableOptions = {}): string {
  let text = markdown.replace(/\r\n?/g, "\n").replace(TOPIC_LINE, "");
  text = text.replace(/```[\s\S]*?(?:```|$)/g, "\n"); // fenced code: shown, not said
  text = text.replace(/^\s*\|.*\|\s*$/gm, ""); // table rows
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ""); // images
  // Skip standalone Markdown & bold headings and redundant inline bold topic prefixes
  // so speech flows like a human talking instead of announcing section headers.
  text = text
    .split("\n")
    .map((line) => (isSpokenHeadingLine(line) ? "" : stripRedundantInlineLabel(line)))
    .join("\n");
  text = withoutLinks(text, options.afterProse === true); // links: never their label twice, never an address
  text = cleanInlineCodeForSpeech(text);
  if (!options.keepPaths) text = shortenPaths(text);
  text = humanizeIdsAndCodeForSpeech(text);
  text = text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, ""); // list markers
  text = text.replace(/^\s*>\s?/gm, ""); // quotes
  text = text.replace(/^\s*[-*_]{3,}\s*$/gm, ""); // rules
  // Emphasis marks, only where they wrap words: `snake_case` keeps its `_`.
  text = text.replace(/(^|[^\w])(\*\*|__|\*|_|~~)(?=\S)([^*_~\n]+?)\2(?=[^\w]|$)/gm, "$1$3");
  // Each remaining line is a clause; end it so the voice pauses there.
  const clauses = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => (/[.!?:;,]$/.test(line) ? line : `${line}.`));
  // The same words are never said twice in a row (a headline and the link under it).
  return withoutRepeats(clauses)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** `parts` without any that is heard as the one before it. */
export function withoutRepeats(parts: readonly string[]): string[] {
  const kept: string[] = [];
  let before = "";
  for (const part of parts) {
    const now = heardAs(part);
    if (now && now === before) continue;
    kept.push(part);
    if (now) before = now;
  }
  return kept;
}

/** Marks that carry meaning here, stood in for by private characters until the rest has gone. */
const KEPT_MARKS = ["-", "/", "=", ">", "<", "#", "!"] as const;
const FIRST_KEPT = 0xe000;
const keptMark = (index: number) => String.fromCharCode(FIRST_KEPT + index);
const ANY_KEPT = new RegExp(`[${keptMark(0)}-${keptMark(KEPT_MARKS.length - 1)}]`, "g");
const keptAs = (text: string) =>
  text.replace(/[-/=><#!]/g, (mark) => keptMark(KEPT_MARKS.indexOf(mark as (typeof KEPT_MARKS)[number])));

const RAW_ADDRESS = /(?:\bhttps?:\/\/|\bwww\.)[^\s`"'<>)\]}]*[^\s`"'<>)\]}.,;:!?]/g;
/**
 * Each raw address as nothing when it ends words that already say something (at
 * least `NEWS_WORDS` before it, nothing after), and as "a link" otherwise, where the
 * sentence would break without it ("See a link", "Open a link now").
 */
function addressesAsWords(text: string): string {
  return text.replace(RAW_ADDRESS, (address: string, at: number) =>
    wordsIn(text.slice(at + address.length)).length === 0 && completeWithoutLink(text.slice(0, at)) ? "" : "a link",
  );
}

/**
 * `text` with its English contractions said in full, by the grammar around them (`compromise`'s
 * own reading: "he's gone" is "he has", "it's fine" is "it is", "I'd gone" is "I had"), never a
 * word list (the owner, 2026-11-11: "I'm here" was not read clearly, and "we can't add them all").
 * A possessive ("the agent's") is left as it is. Only a line with an apostrophe is parsed.
 * Called by `sayableText` and `engineSpeech.ts` (every line the engine's voice is given).
 */
export function fullWords(text: string): string {
  const plain = text.replace(/[’‘]/g, "'");
  if (!plain.includes("'")) return plain;
  const doc = nlp(plain);
  doc.contractions().expand();
  return doc.text();
}

/** A command's flag: ends at a space, the end, a closing mark, or punctuation that ends a word. */
const FLAG = /(^|[\s`'"([{])--?[A-Za-z][\w-]*(=\S*?)?(?=[.,;:!?]*(?:\s|$)|[`'")\]}])/g;
const NUMBER = String.raw`\d+(?:\.\d+)?`;
const COMPACT_RANGE = new RegExp(String.raw`(?<![\w${keptMark(0)}-]|\d\.)(${NUMBER})[-–—](${NUMBER})(?![\w-]|\.\d)`, "g");
const SPACED_DASH = new RegExp(String.raw`(?<![\w.])(${NUMBER})\s+[-–—]\s+(${NUMBER})(?![\w-]|\.\d)`, "g");
const DATE = /(?<![\w/-])(?:\d{4}([-/])\d{1,2}\1\d{1,2}|\d{1,2}([-/])\d{1,2}\2\d{2,4})(?![\w/-])/g;
const RATIO = new RegExp(String.raw`(?<![\w./-])${NUMBER}/${NUMBER}(?![\w/-]|\.\d)`, "g");
const COMPARISON = /(?<=[\w.)])\s(?:[<>=!]=|[<>=]|===|!==)\s(?=[-\w.(])/g;
const ONE_LETTER_LANGUAGE = /(?<![\w#])[A-Za-z]#(?![\w#])/g;

/** Numbers and comparisons, said by what they mean rather than dropped with the marks in them. */
function keepMeaningfulMarks(text: string): string {
  return text
    .replace(DATE, keptAs)
    .replace(RATIO, keptAs)
    .replace(COMPACT_RANGE, "$1 to $2")
    .replace(SPACED_DASH, (_whole: string, from: string, to: string) =>
      // `10 - 20` counts up, a range; `10 - 5` can only be a subtraction.
      Number(to) >= Number(from) ? `${from} to ${to}` : `${from} minus ${to}`,
    )
    .replace(COMPARISON, keptAs)
    .replace(ONE_LETTER_LANGUAGE, keptAs);
}

/**
 * What a voice can say of `text`, the last step before any speech (speech.ts
 * `speak`): a computer's voice says every mark it sees (the owner, 2026-11-04:
 * notifications read out "dash", "slash", the whole command). A raw address
 * becomes "a link", as in a reply (`speakableText`); a command's flags and a real
 * path's folders go, also before punctuation or a closing mark; a dash or marks
 * become a pause or a space. What the marks mean stays: `3-5` is "3 to 5", and
 * `2026-11-04`, `24/7`, `3.5/4.5`, `x > 5`, `a = b`, `C#` and `.env` stay as written.
 * Contractions are said in full (`fullWords`).
 */
const CURRENCY_PLURAL: Record<string, string> = { $: "dollars", "£": "pounds", "€": "euros", "₹": "rupees" };
const SCALE_LETTER: Record<string, string> = { K: "thousand", k: "thousand", M: "million", B: "billion", T: "trillion" };
const SCALE_LETTER_CURRENCY: Record<string, string> = {
  ...SCALE_LETTER,
  m: "million",
  b: "billion",
  t: "trillion",
};

/**
 * Expand financial & compact scale shorthand for clear speech:
 * `$1.5 billion` / `$1.5B` -> `1.5 billion dollars`, `1.5B` -> `1.5 billion`, `$1.5` -> `1.5 dollars`,
 * `₹426.5` -> `426.5 rupees`.
 * Leaves `1.5`, `$5.21`, `10GB`, `v1.2.3`, and ranges like `1.5-2.5 GB` untouched.
 */
function normalizeSpokenNumbers(text: string): string {
  return (
    text
      // `$1.5B`, `€2.3M`, `£500K`, `$1.2T`, `₹500K`
      .replace(/(?<![\w])([$£€₹])(\d+(?:,\d{3})*(?:\.\d+)?)([KkMmBbTt])(?![A-Za-z0-9])/g, (_m, cur: string, num: string, s: string) => {
        const scale = SCALE_LETTER_CURRENCY[s];
        const unit = CURRENCY_PLURAL[cur];
        return scale && unit ? `${num} ${scale} ${unit}` : _m;
      })
      // `$1.5 billion`, `€2 million`, `£50 thousand`, `₹10 billion`
      .replace(
        /(?<![\w])([$£€₹])(\d+(?:,\d{3})*(?:\.\d+)?)\s+(thousand|million|billion|trillion)\b/gi,
        (_m, cur: string, num: string, scale: string) => `${num} ${scale.toLowerCase()} ${CURRENCY_PLURAL[cur] ?? ""}`.trim(),
      )
      // `$1.5` or `₹426.5` (1 decimal digit or 3+ decimals, NOT two-digit cents like `$5.21`)
      .replace(/(?<![\w])([$£€₹])(\d+(?:,\d{3})*)\.(\d+)(?![\d.])/g, (m, cur: string, whole: string, frac: string) =>
        frac.length === 2 ? m : `${whole}.${frac} ${CURRENCY_PLURAL[cur] ?? ""}`.trim(),
      )
      // Whole `₹426` (TTS engines often skip or misread the rupee symbol `₹`)
      .replace(/(?<![\w])₹(\d+(?:,\d{3})*(?:\.\d{2})?)(?![\d.])/g, "$1 rupees")
      // Plain `1.5B`, `2.3M`, `500K`, `500k`, `1.2T` (uppercase M/B/T so `1.5m` meters stays intact)
      .replace(/(?<![\w$£€₹])(\d+(?:,\d{3})*(?:\.\d+)?)([KkMBT])(?![A-Za-z0-9])/g, (_m, num: string, s: string) => {
        const scale = SCALE_LETTER[s];
        return scale ? `${num} ${scale}` : _m;
      })
  );
}

/**
 * Spell out uppercase country & currency abbreviations so TTS engines never misread
 * `US` ("US dollar", "US markets") as the English pronoun "us", or `UK`/`EU`/`UAE`/`USD` as words.
 * Case-sensitive and guarded against ALL-CAPS phrases like `ABOUT US` or `CONTACT US`.
 */
function normalizeSpokenCountryAndCurrency(text: string): string {
  return (
    text
      // `US$` / `U.S.$` before a number -> `U S dollars`
      .replace(/(?<![A-Za-z])(?:U\.S\.|US)\$(\d+(?:,\d{3})*(?:\.\d+)?)/g, "$1 U S dollars")
      // Currency codes right after a number: `47,920 USD` -> `47,920 U S dollars`
      .replace(/(\d+(?:,\d{3})*(?:\.\d+)?)\s*USD\b/g, "$1 U S dollars")
      .replace(/(\d+(?:,\d{3})*(?:\.\d+)?)\s*INR\b/g, "$1 Indian rupees")
      .replace(/(\d+(?:,\d{3})*(?:\.\d+)?)\s*GBP\b/g, "$1 British pounds")
      .replace(/(\d+(?:,\d{3})*(?:\.\d+)?)\s*EUR\b/g, "$1 euros")
      .replace(/(\d+(?:,\d{3})*(?:\.\d+)?)\s*JPY\b/g, "$1 Japanese yen")
      .replace(/(\d+(?:,\d{3})*(?:\.\d+)?)\s*CAD\b/g, "$1 Canadian dollars")
      .replace(/(\d+(?:,\d{3})*(?:\.\d+)?)\s*AUD\b/g, "$1 Australian dollars")
      // Standalone currency codes
      .replace(/\bUSD\b/g, "U S dollar")
      .replace(/\bINR\b/g, "Indian rupee")
      .replace(/\bGBP\b/g, "British pound")
      .replace(/\bEUR\b/g, "euro")
      .replace(/\bJPY\b/g, "Japanese yen")
      // Dotted country abbreviations (unambiguous in any case position)
      .replace(/\bU\.S\.A\.(?=\s|$|[,!?;:)])/g, "U S A")
      .replace(/\bU\.S\.(?=\s|$|[,!?;:)])/g, "U S")
      .replace(/\bU\.K\.(?=\s|$|[,!?;:)])/g, "U K")
      .replace(/\bU\.A\.E\.(?=\s|$|[,!?;:)])/g, "U A E")
      .replace(/\bE\.U\.(?=\s|$|[,!?;:)])/g, "E U")
      .replace(/\bU\.N\.(?=\s|$|[,!?;:)])/g, "U N")
      // Uppercase country short names (never touching lowercase `us`, nor ALL-CAPS `ABOUT US` / `CONTACT US`)
      .replace(/(?<![A-Z]{2}\s)\bUSA\b/g, "U S A")
      .replace(/(?<![A-Z]{2}\s)\bUS\b/g, "U S")
      .replace(/(?<![A-Z]{2}\s)\bUK\b/g, "U K")
      .replace(/(?<![A-Z]{2}\s)\bUAE\b/g, "U A E")
      .replace(/(?<![A-Z]{2}\s)\bEU\b/g, "E U")
      .replace(/(?<![A-Z]{2}\s)\bUN\b/g, "U N")
  );
}

/** Unresolved privacy placeholder tags like `{{OWNER_NAME}}` must never be spoken aloud as "OWNER NAME". */
const PRIVACY_TAG = /\{\{[A-Za-z0-9_-]{1,48}\}\}/g;

export function sayableText(text: string): string {
  // Everything said passes here last, so a `Topic:` line, unresolved `{{TOKEN}}`, or raw machine ID is never spoken aloud.
  const withoutIds = humanizeIdsAndCodeForSpeech(
    cleanInlineCodeForSpeech(text.replace(TOPIC_LINE, "").replace(PRIVACY_TAG, " ")),
  );
  const words = normalizeSpokenCountryAndCurrency(normalizeSpokenNumbers(withoutIds));
  const cleaned = keepMeaningfulMarks(shortenPaths(addressesAsWords(fullWords(words))).replace(FLAG, "$1"))
    .replace(/\s*[—–]\s*|\s+-+\s+/g, ", ") // a dash between words is a pause
    .replace(/([A-Za-z0-9])[-_/\\]+(?=[A-Za-z0-9])/g, "$1 ") // kebab-case, snake_case, either/or
    .replace(/[`*_#|<>=~^{}[\]()"\\/]+/g, " ") // marks nobody says
    .replace(/(^|\s)-+(?=\s|$)/g, "$1") // a dash left alone
    .replace(/\s+([,.!?:;])(?=\s|$)/g, "$1") // not before `.5` or `.env`
    .replace(/([,:;])(?:\s*[,:;])+/g, "$1")
    .replace(/\s+/g, " ")
    .replace(/^(?:[,;:]\s*|[.!?]+(?:\s+|$))+/, "") // what a flag alone left
    .trim();
  return cleaned.replace(ANY_KEPT, (mark) => KEPT_MARKS[mark.charCodeAt(0) - FIRST_KEPT]!);
}

export function wordCount(text: string): number {
  const words = text.trim().split(/\s+/);
  return words[0] ? words.length : 0;
}

/** Abbreviations whose trailing dot does not end a sentence. */
const SENTENCE_ABBREVIATION =
  /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|mr|mrs|ms|dr|prof|st|jr|sr|inc|ltd|corp|no|fig|u\.s|u\.k)\.$/i;

/**
 * Sentences end at `.`, `!`, `?` or Hindi's `।` followed by whitespace: the dot in
 * `app.ts`, `Node.js`, `1.5`, or `Dr. Smith` is NOT the end of a sentence.
 */
export function sentences(text: string): string[] {
  const raw = text
    .split(/(?<=[.!?।])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  const merged: string[] = [];
  for (const part of raw) {
    const prev = merged[merged.length - 1];
    if (prev && SENTENCE_ABBREVIATION.test(prev)) {
      merged[merged.length - 1] = `${prev} ${part}`;
    } else {
      merged.push(part);
    }
  }
  return withoutRepeats(merged);
}

/** Whole sentences from the start, up to about `maxWords` words. */
export function firstSentences(text: string, maxWords: number): string {
  const all = sentences(text);
  const kept: string[] = [];
  let words = 0;
  for (const sentence of all) {
    const count = wordCount(sentence);
    if (kept.length > 0 && words + count > maxWords) break;
    kept.push(sentence);
    words += count;
  }
  return kept.join(" ");
}
