// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { heardAs, speakableText } from "./speakable";

/*
 * Assistant text as it is written, cut into whole sentences to say (the owner:
 * "like streaming but full sentence"). Text goes in piece by piece; a sentence
 * comes out once it is complete, and never twice, because what came out leaves
 * the buffer. Never half a sentence, and never code: a fenced block is dropped
 * whole, a table row or a heading waits for the end of its line.
 */

/** An end of sentence: its mark, any closing quote or emphasis, and the space that shows it really ended. */
const SENTENCE_END = /[.!?]+["'’”)\]*_~`]*(?=\s)/g;
/** A dot that does not end a sentence. */
const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|mr|mrs|ms|dr|fig)\.$/i;
/** A numbered list's marker on its own. */
const LIST_MARKER = /^\s*\d+[.)]$/;
const FENCE = /^\s*(?:```|~~~)/;
/** A line whose start says it must be whole before it can be judged: a fence forming, a table row, a heading. */
const WAIT_FOR_LINE = /^\s*(?:[`~]|\||#)/;
const WHOLE_LINE = /^\s*(?:\||#)/;
const SAYABLE = /[\p{L}\p{N}]/u;

const count = (text: string, mark: string) => text.split(mark).length - 1;

/** Whether `candidate` can stop here: not inside inline code or a link, not an abbreviation or a list marker. */
function endsCleanly(candidate: string): boolean {
  if (ABBREVIATION.test(candidate) || LIST_MARKER.test(candidate)) return false;
  if (count(candidate, "`") % 2 === 1) return false;
  return count(candidate, "[") <= count(candidate, "]");
}

/** Where the first whole sentence of `text` ends; -1 when none has. */
function nextEnd(text: string): number {
  for (const match of text.matchAll(SENTENCE_END)) {
    const end = match.index + match[0].length;
    if (endsCleanly(text.slice(0, end))) return end;
  }
  return -1;
}

export class SentenceStream {
  private buffer = "";
  private inFence = false;
  /** Words were said from this paragraph already: a link alone after them is their label, not news to say. */
  private said = false;
  /** The last sentence given out as it is heard: the same words are never given twice in a row. */
  private last = "";

  /**
   * A piece of raw markdown as words to say, or none: code and marks gone, emphasis
   * a sentence end cut in two too, links without their label or address when the
   * words before them already said it (speakable.ts `speakableText`), and never
   * the sentence just given again.
   */
  private spoken(raw: string): string[] {
    const words = speakableText(raw.replace(/\*\*|~~/g, ""), { afterProse: this.said });
    if (!SAYABLE.test(words)) return [];
    this.said = true;
    const heard = heardAs(words);
    if (heard && heard === this.last) return [];
    this.last = heard;
    return [words];
  }

  /** A whole line's sentences. A table row or a heading is judged whole: its dots end nothing. */
  private lineSentences(line: string): string[] {
    if (WHOLE_LINE.test(line)) return this.spoken(line);
    const out: string[] = [];
    let rest = line;
    for (let end = nextEnd(rest); end >= 0; end = nextEnd(rest)) {
      out.push(...this.spoken(rest.slice(0, end)));
      rest = rest.slice(end).trimStart();
    }
    return [...out, ...this.spoken(rest)];
  }

  /** More of the text: the sentences it completed, in order. */
  push(text: string): string[] {
    this.buffer += text.replace(/\r\n?/g, "\n");
    return this.drain();
  }

  /** The message ended (its turn, or a tool call after it): what is left is whole. Code left open is dropped. */
  endOfMessage(): string[] {
    const out = this.drain();
    const rest = this.buffer;
    this.buffer = "";
    const open = this.inFence || FENCE.test(rest);
    this.inFence = false;
    const all = open ? out : [...out, ...this.lineSentences(rest)];
    // The next message is a new paragraph.
    this.said = false;
    return all;
  }

  private drain(): string[] {
    const out: string[] = [];
    for (;;) {
      const newline = this.buffer.indexOf("\n");
      if (newline >= 0) {
        const line = this.buffer.slice(0, newline);
        this.buffer = this.buffer.slice(newline + 1);
        if (FENCE.test(line)) this.inFence = !this.inFence;
        else if (!line.trim()) this.said = false; // a new paragraph
        else if (!this.inFence) out.push(...this.lineSentences(line));
        continue;
      }
      if (this.inFence || WAIT_FOR_LINE.test(this.buffer)) return out;
      const end = nextEnd(this.buffer);
      if (end < 0) return out;
      out.push(...this.spoken(this.buffer.slice(0, end)));
      this.buffer = this.buffer.slice(end).trimStart();
    }
  }
}
