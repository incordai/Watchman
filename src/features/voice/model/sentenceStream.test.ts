// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { buildProfileTokenMap, detokenizeStreamingText } from "../../profile/model/privacyVault";
import { SentenceStream } from "./sentenceStream";

/** Feeds `text` a few characters at a time, as a stream does; every sentence out, with how much had gone in. */
function streamed(text: string, step = 3) {
  const stream = new SentenceStream();
  const out: { sentence: string; after: number }[] = [];
  for (let at = 0; at < text.length; at += step) {
    for (const sentence of stream.push(text.slice(at, at + step))) out.push({ sentence, after: at + step });
  }
  for (const sentence of stream.endOfMessage()) out.push({ sentence, after: text.length });
  return out;
}
const said = (text: string, step?: number) => streamed(text, step).map((item) => item.sentence);

describe("SentenceStream", () => {
  it("gives a sentence only once it is whole, never half of one", () => {
    const stream = new SentenceStream();
    expect(stream.push("I fixed the bu")).toEqual([]);
    expect(stream.push("g.")).toEqual([]);
    expect(stream.push(" Now I'll")).toEqual(["I fixed the bug."]);
    expect(stream.endOfMessage()).toEqual(["Now I'll."]);
  });

  // The owner, 2026-11-27: "it says 'today is', stops, then says 'a good day'". A line the agent wrapped mid-sentence is
  // held and said with the rest of its sentence, however the text arrives. Fails if half a sentence is said at a line break.
  it("never says half a sentence at a line the agent wrapped", () => {
    for (const step of [1, 3, 7, 200]) {
      expect(said("Today is\na good day. Let's\nbegin with the\nplan.", step)).toEqual(["Today is a good day.", "Let's begin with the plan."]);
    }
    const stream = new SentenceStream();
    expect(stream.push("Today is\n")).toEqual([]);
    expect(stream.push("a good day. Next")).toEqual(["Today is a good day."]);
  });

  // A list item, a heading or a new paragraph still ends what came before: an unfinished line is said, not held across it.
  it("says a held line alone when a list, a heading or a new paragraph follows, and list items at their line's end", () => {
    expect(said("Here is what I found\n- the cache is stale\n- the key expired\n")).toEqual([
      "Here is what I found.",
      "the cache is stale.",
      "the key expired.",
    ]);
    expect(said("Almost done\n\nNext part starts here.")).toEqual(["Almost done.", "Next part starts here."]);
    expect(said("A wrapped\nline with no end")).toEqual(["A wrapped line with no end."]);
  });

  it("gives each sentence as soon as it exists, before the message ends", () => {
    const text = "First I read the file. Then I changed it. Last";
    const out = streamed(text);
    expect(out.map((item) => item.sentence)).toEqual(["First I read the file.", "Then I changed it.", "Last."]);
    expect(out[0]!.after).toBeLessThan(text.indexOf("Then") + 3);
  });

  it("skips Markdown headings, stacked subheadings, standalone bold headings, and redundant inline topic labels — speaking only the natural prose inside", () => {
    expect(said("Here is the plan.\n\n## How I'd build it\n\nFirst the model. Then the screen.\n")).toEqual([
      "Here is the plan.",
      "First the model.",
      "Then the screen.",
    ]);
    const stacked = [
      "## Crypto & Markets",
      "### Bitcoin ETF Flows",
      "**Bitcoin:** Bitcoin ETFs saw $190M in inflows today.",
      "**AI & Dev Tools**",
      "- **Cua:** Cua launched an open-source sandbox for computer-use agents.",
    ].join("\n");
    for (const step of [1, 3, 7, 200]) {
      expect(said(stacked, step)).toEqual([
        "Bitcoin ETFs saw $190M in inflows today.",
        "Cua launched an open-source sandbox for computer-use agents.",
      ]);
    }
  });

  it("never says code, in a fence however it arrives", () => {
    const text = "Look at this.\n```ts\nconst a = 1. b = 2.\nrun();\n```\nThat is all.\n";
    expect(said(text, 1)).toEqual(["Look at this.", "That is all."]);
    expect(said(text, 200)).toEqual(["Look at this.", "That is all."]);
  });

  it("drops a fence still open when the message ends", () => {
    expect(said("Look.\n```ts\nconst a = 1;\n")).toEqual(["Look."]);
  });

  it("does not stop at a dot inside a word, a path, inline code or a link's words", () => {
    expect(said("Fixed app.ts in Node.js today. Next `a. b` is code. See [the. docs](http://x.y) now.\n", 2)).toEqual([
      "Fixed app.ts in Node.js today.",
      "Next a. b is code.",
      "See the. docs now.",
    ]);
  });

  it("does not stop at an abbreviation or a list number", () => {
    expect(said("Use tools e.g. grep here. Fine.\n1. First thing\n2. Second thing\n", 2)).toEqual([
      "Use tools e.g. grep here.",
      "Fine.",
      "First thing.",
      "Second thing.",
    ]);
  });

  it("waits for a table row's whole line and says none of it", () => {
    expect(said("Table next.\n| a. b | c. d |\n|---|---|\nDone.\n", 2)).toEqual(["Table next.", "Done."]);
  });

  it("leaves no stray marks from emphasis cut by a sentence end", () => {
    expect(said("**One thing. Two things.** Three.\n")).toEqual(["One thing.", "Two things.", "Three."]);
  });

  it("says each sentence once however the text is cut", () => {
    const text = "One here. Two here! Three here?\n\nFour here.\n";
    for (const step of [1, 2, 3, 5, 7, 50]) {
      expect(said(text, step)).toEqual(["One here.", "Two here!", "Three here?", "Four here."]);
    }
  });

  it("never breaks mid-sentence on commas, decimals like 1.5, or U.S. abbreviations", () => {
    const text = "Bitcoin added $1.5 billion, while U.S. markets rose 1.5 percent, and Dr. Smith stayed bullish. Next line.";
    for (const step of [1, 3, 7, 100]) {
      expect(said(text, step)).toEqual([
        "Bitcoin added $1.5 billion, while U.S. markets rose 1.5 percent, and Dr. Smith stayed bullish.",
        "Next line.",
      ]);
    }
  });

  it("detokenizes streaming owner tags synchronously and holds back partial {{ tokens", () => {
    const map = buildProfileTokenMap(
      { name: "Ravikash Gupta", place: "Santa Rosa", country: "Honduras" },
      { "{{OWNER_EMAIL}}": "ravi@incord.ai" },
    );
    expect(detokenizeStreamingText("Hello {{OWNER_N", map, false)).toBe("Hello ");
    expect(detokenizeStreamingText("Hello {{OWNER_NAME}}, check {{OWNER_EMAIL}}.", map, false)).toBe(
      "Hello Ravikash Gupta, check ravi@incord.ai.",
    );
  });
});
