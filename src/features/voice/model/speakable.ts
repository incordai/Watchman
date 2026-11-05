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

export interface SpeakableOptions {
  /**
   * Keep paths whole, not shortened to a file name: an approval names exactly
   * what will run or change, and `hosts` alone would hide what is being approved.
   * `pathsAsWords` then says them without their slashes.
   */
  keepPaths?: boolean;
}

export function speakableText(markdown: string, options: SpeakableOptions = {}): string {
  let text = markdown.replace(/\r\n?/g, "\n");
  text = text.replace(/```[\s\S]*?(?:```|$)/g, "\n"); // fenced code: shown, not said
  text = text.replace(/^\s*\|.*\|\s*$/gm, ""); // table rows
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ""); // images
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1"); // links keep their words
  text = text.replace(/https?:\/\/\S+/g, "a link");
  text = text.replace(/`([^`]+)`/g, "$1"); // inline code keeps its words
  if (!options.keepPaths) text = shortenPaths(text);
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, ""); // headings
  text = text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, ""); // list markers
  text = text.replace(/^\s*>\s?/gm, ""); // quotes
  text = text.replace(/^\s*[-*_]{3,}\s*$/gm, ""); // rules
  // Emphasis marks, only where they wrap words: `snake_case` keeps its `_`.
  text = text.replace(/(^|[^\w])(\*\*|__|\*|_|~~)(?=\S)([^*_~\n]+?)\2(?=[^\w]|$)/gm, "$1$3");
  // Each remaining line is a clause; end it so the voice pauses there.
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => (/[.!?:;,]$/.test(line) ? line : `${line}.`))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Marks that carry meaning here, stood in for by private characters until the rest has gone. */
const KEPT_MARKS = ["-", "/", "=", ">", "<", "#", "!"] as const;
const FIRST_KEPT = 0xe000;
const keptMark = (index: number) => String.fromCharCode(FIRST_KEPT + index);
const ANY_KEPT = new RegExp(`[${keptMark(0)}-${keptMark(KEPT_MARKS.length - 1)}]`, "g");
const keptAs = (text: string) =>
  text.replace(/[-/=><#!]/g, (mark) => keptMark(KEPT_MARKS.indexOf(mark as (typeof KEPT_MARKS)[number])));

const RAW_ADDRESS = /(?:\bhttps?:\/\/|\bwww\.)[^\s`"'<>)\]}]*[^\s`"'<>)\]}.,;:!?]/g;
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
 */
export function sayableText(text: string): string {
  const cleaned = keepMeaningfulMarks(shortenPaths(text.replace(RAW_ADDRESS, "a link")).replace(FLAG, "$1"))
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

/**
 * Sentences end at `.`, `!`, `?` or Hindi's `।` followed by a space: the dot in
 * `app.ts` or `Node.js` is part of a word, not the end of a sentence.
 */
export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?।])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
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
