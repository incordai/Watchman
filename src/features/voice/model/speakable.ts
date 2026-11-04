/*
 * Agent replies are written to be read: code, tables, links and markdown
 * marks. Spoken, those are noise. This turns a reply into sentences a voice
 * can say, without a model.
 */

/** A path to a file with an extension: spoken, only its file name matters. */
const FILE_PATH = /(?:[A-Za-z]:)?[\\/]?(?:[\w.@-]+[\\/])+([\w@-]+\.[A-Za-z0-9]{1,8})\b/g;

export interface SpeakableOptions {
  /**
   * Keep paths whole. An approval names exactly what will run or change, and
   * shortening `/etc/hosts` to `hosts` would hide what is being approved.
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
  if (!options.keepPaths) text = text.replace(FILE_PATH, "$1");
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

/**
 * What a voice can say of `text`, the last step before any speech (speech.ts
 * `speak`): a computer's voice says every mark it sees (the owner, 2026-11-04:
 * notifications read out "dash", "slash", the whole command). A command's flags
 * and a path's folders go, and a dash or marks become a pause or a space. Words
 * and numbers stay, `3.5` and `app.ts` too.
 */
export function sayableText(text: string): string {
  return text
    .replace(FILE_PATH, "$1")
    .replace(/(^|\s)--?[A-Za-z][\w-]*(=\S*)?(?=\s|$)/g, "$1") // a command's flags
    .replace(/\s*[—–]\s*|\s+-+\s+/g, ", ") // a dash between words is a pause
    .replace(/([A-Za-z0-9])[-_/\\]+(?=[A-Za-z0-9])/g, "$1 ") // kebab-case, snake_case, either/or
    .replace(/[`*_#|<>=~^{}[\]()"\\/]+/g, " ") // marks nobody says
    .replace(/(^|\s)-+(?=\s|$)/g, "$1") // a dash left alone
    .replace(/\s+([,.!?:;])/g, "$1")
    .replace(/([,:;])(?:\s*[,:;])+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function wordCount(text: string): number {
  const words = text.trim().split(/\s+/);
  return words[0] ? words.length : 0;
}

/**
 * Sentences end at `.`, `!` or `?` followed by a space: the dot in `app.ts`
 * or `Node.js` is part of a word, not the end of a sentence.
 */
export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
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
