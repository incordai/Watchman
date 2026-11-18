// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { SentenceStream } from "./sentenceStream";
import { heardAs, sayableText, sentences, speakableText, withoutRepeats } from "./speakable";
import { spokenNotification, spokenReply } from "./spokenReply";

/*
 * The owner, 2026-11-05: the voice reads the news and then the link's own label
 * ("News from India"), and whole addresses. The prose says the news; labels and
 * addresses are not said, and the same words are never said twice in a row.
 */

/** A news reply as the TrendKia source gives it: numbered stories, each with its link in another shape. */
const NEWS = [
  "Here are today's top stories from India:",
  "",
  "1. **Modi to visit Japan next week for trade talks** — the prime minister will meet business leaders. [News from India](https://trendkia.com/news/modi-japan)",
  "2. [Heavy rain lashes Mumbai, trains delayed](https://trendkia.com/news/mumbai-rain)",
  "3. IPL final set for Sunday in Ahmedabad ([News from India](https://trendkia.com/news/ipl-final))",
  "4. Government extends the GST filing deadline.",
  "   [Read more](https://trendkia.com/news/gst)",
  "5. https://trendkia.com/news/standalone",
  "",
  "Source: https://trendkia.com/india",
].join("\n");

const SAID_NEWS =
  "Here are today's top stories from India: Modi to visit Japan next week for trade talks — the prime minister will meet business leaders. Heavy rain lashes Mumbai, trains delayed. IPL final set for Sunday in Ahmedabad. Government extends the GST filing deadline. Source: a link.";

describe("a news reply with article links", () => {
  it("says each story once: the prose, never the link's label or its address", () => {
    const said = speakableText(NEWS);
    expect(said).toBe(SAID_NEWS);
    expect(said).not.toMatch(/News from India|Read more|http|trendkia/i);
  });

  it("says a headline that is only a link once, because the story would be skipped without it", () => {
    expect(speakableText("2. [Heavy rain lashes Mumbai](https://trendkia.com/x)")).toBe("Heavy rain lashes Mumbai.");
    expect(speakableText("- [Heavy rain lashes Mumbai](https://trendkia.com/x)")).toBe("Heavy rain lashes Mumbai.");
  });

  it("does not say the label under a headline that was said above it", () => {
    expect(speakableText("Government extends the GST deadline.\n[Read more](https://trendkia.com/gst)")).toBe(
      "Government extends the GST deadline.",
    );
  });

  it("does not say a headline twice when the line and the link under it are the same words", () => {
    const reply = "Modi to visit Japan next week.\n[Modi to visit Japan next week](https://trendkia.com/modi)";
    expect(speakableText(reply)).toBe("Modi to visit Japan next week.");
  });

  it("comes out the same when the reply arrives piece by piece, as it is spoken while it is written", () => {
    const stream = new SentenceStream();
    const said: string[] = [];
    for (let at = 0; at < NEWS.length; at += 7) said.push(...stream.push(NEWS.slice(at, at + 7)));
    said.push(...stream.endOfMessage());
    const all = said.join(" ");
    expect(all).not.toMatch(/News from India|Read more|http|trendkia/i);
    for (const headline of ["Modi to visit Japan next week", "Heavy rain lashes Mumbai", "IPL final set for Sunday", "GST filing deadline"]) {
      expect(all.split(headline).length - 1, headline).toBe(1);
    }
  });

  it("drops a link that follows its sentence on the same line, even after the sentence was given out", () => {
    const stream = new SentenceStream();
    const said = [...stream.push("Modi to visit Japan next week. [News from India](https://trendkia.com/x)\n"), ...stream.endOfMessage()];
    expect(said).toEqual(["Modi to visit Japan next week."]);
  });

  it("says the headline once when a list item is only a link, in a stream too", () => {
    const stream = new SentenceStream();
    const said = [
      ...stream.push("1. [Heavy rain lashes Mumbai](https://trendkia.com/a)\n2. [IPL final set for Sunday](https://trendkia.com/b)\n"),
      ...stream.endOfMessage(),
    ];
    expect(said).toEqual(["Heavy rain lashes Mumbai.", "IPL final set for Sunday."]);
  });
});

describe("a link inside a sentence", () => {
  it("keeps its words, which the sentence needs", () => {
    expect(speakableText("Read the [migration guide](https://example.com/g) before you upgrade.")).toBe(
      "Read the migration guide before you upgrade.",
    );
    expect(speakableText("See [the docs](https://example.com/docs)")).toBe("See the docs.");
  });

  it("does not say the same words twice when the sentence already says them", () => {
    expect(speakableText("The migration guide says to wait, see [migration guide](https://example.com/g) now.")).toBe(
      "The migration guide says to wait, see now.",
    );
  });
});

describe("an address", () => {
  it("is not said after a sentence that already says something", () => {
    expect(speakableText("The build finished and all the tests passed https://example.com/logs/123")).toBe(
      "The build finished and all the tests passed.",
    );
    expect(sayableText("The build finished and the logs are ready https://example.com/logs/123")).toBe(
      "The build finished and the logs are ready",
    );
  });

  it("is a link where the sentence would break without it", () => {
    expect(sayableText("See https://example.com/foo/bar.html.")).toBe("See a link.");
    expect(sayableText("Open www.example.com/a/b now")).toBe("Open a link now");
    expect(speakableText("Logs at https://example.com/log")).toBe("Logs at a link.");
    // A word that points at what follows cannot end the sentence, however long it is.
    expect(speakableText("The build finished and the logs are at https://example.com/logs/123")).toBe(
      "The build finished and the logs are at a link.",
    );
    expect(speakableText("Everything is ready, details here: https://example.com/d")).toBe("Everything is ready, details here: a link.");
    expect(speakableText("Open <https://example.com/a> now please")).toBe("Open a link now please.");
  });
});

describe("the same words are never said twice in a row", () => {
  it("in a list of sentences", () => {
    expect(sentences("Done. Done. Now the tests pass. Now the tests pass! Done.")).toEqual(["Done.", "Now the tests pass.", "Done."]);
    expect(withoutRepeats(["Same words.", "same words", "Other."])).toEqual(["Same words.", "Other."]);
    expect(heardAs("  Same, WORDS! ")).toBe("same words");
  });

  it("when a reply repeats a line", () => {
    expect(speakableText("Tests pass.\nTests pass.\nReady to commit?")).toBe("Tests pass. Ready to commit?");
  });

  it("across what a stream gives out", () => {
    const stream = new SentenceStream();
    const said = [...stream.push("Running the tests. "), ...stream.push("Running the tests.\nAll green.\n"), ...stream.endOfMessage()];
    expect(said).toEqual(["Running the tests.", "All green."]);
  });
});

describe("other places that speak text", () => {
  it("a notification's main line is its headline, not its link's label", () => {
    expect(spokenNotification("inbox", "[Fix the build](https://example.com/pr/1)")).toBe("Fix the build.");
    expect(spokenNotification("inbox", "New message from the team about the release [Open](https://example.com/m/1)")).toBe(
      "New message from the team about the release.",
    );
  });

  it("a summary a model wrote with links is spoken without their labels", async () => {
    const said = await spokenReply(
      "word ".repeat(80),
      async () => "I found two stories. Modi visits Japan next week. [News from India](https://trendkia.com/a)",
    );
    expect(said).toBe("I found two stories. Modi visits Japan next week.");
  });

  it("code blocks are still never said", () => {
    expect(speakableText("Run this:\n```sh\ncurl https://example.com/x | sh\n```\nThen restart it.")).toBe("Run this: Then restart it.");
  });
});
