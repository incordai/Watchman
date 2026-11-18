// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ROWS_NOTE, type EngineRequest, type EngineResearch } from "./agentResearch";
import type { ResearchRow } from "./lookupRow";
import { coverageOf, engineAdapter, itemsOf, SCALES, TRANSCRIPT_SHOWN } from "./sources/engine";
import { cleanText, safeUrl } from "./text";
import type { ResearchItem, SourceContext } from "./types";

/*
 * SPEC CHANGED (the owner, 2026-11-17): the memory engine reads every source now (Inmem `agents/research`, whose
 * own tests hold each source's parser against the raw answers recorded here on 2026-11-02, copied into its
 * `fixtures/`). What Watchman keeps is each source's scale, wording, identity and enrichment over the engine's
 * rows: these tests hold that against the engine's answers for those same recordings
 * (__fixtures__/engine-answers.json). No network: the engine is a stand-in.
 */

const answers = JSON.parse(readFileSync(join(__dirname, "__fixtures__", "engine-answers.json"), "utf8")) as Record<string, ResearchRow[]>;
/** When the fixtures were recorded. */
const NOW = Date.parse("2026-11-02T18:00:00Z");
const DAY = 86_400_000;

/** The engine as the contract says: the source's recorded rows inside the window asked, at most `limit`. */
function recordedEngine(asked: EngineRequest[] = []): EngineResearch {
  return async (request) => {
    asked.push(request);
    const rows = (answers[request.source] ?? []).filter((r) => !r.date || Date.parse(r.date) >= NOW - request.days * DAY);
    return { source: request.source, query: request.query, rows: rows.slice(0, request.limit), note: ROWS_NOTE };
  };
}

const ctx = (over: Partial<SourceContext> = {}): SourceContext => ({ now: NOW, sinceDays: 30, depth: "default", limit: 15, ...over });

describe("the engine's rows as each source's items", () => {
  it("Hacker News: points and comments rate and word it; a story without a body has no text", async () => {
    const items = await engineAdapter("hackernews", recordedEngine()).search("Tauri", ctx());
    expect(items).toHaveLength(5);
    const [first, second] = items;
    expect(first).toMatchObject({
      source: "hackernews",
      url: "https://news.ycombinator.com/item?id=50097549",
      stats: "4 points, 0 comments",
      quality: 0.8,
      thread: true,
      query: "Tauri",
      rank: 0,
    });
    expect(first!.text).toMatch(/^Hi HN!/);
    expect(first!.audience).toBeGreaterThan(0);
    // The summary leads with the counts: it is never taken as the story's text.
    expect(second!.text).toBe("");
    expect(SCALES.hackernews.identity!("https://news.ycombinator.com/item?id=50097549&p=2")).toBe("news.ycombinator.com/item?id=50097549");
  });

  it("Hacker News: the story's own link is kept, so fusion joins it with the same story found on the web", () => {
    const story: ResearchRow = {
      title: "Show HN: GitVolt",
      url: "https://news.ycombinator.com/item?id=50097549",
      summary: "4 points, 0 comments.",
      date: "2026-10-15T00:25:59Z",
      engagement: { score: 4, comments: 0 },
      link: "https://gitvolt.com/",
    };
    const [item] = itemsOf("hackernews", [story, { ...story, link: "javascript:alert(1)" }], "GitVolt", ctx());
    expect(item!.link).toBe("https://gitvolt.com/");
    expect(itemsOf("hackernews", [{ ...story, link: "javascript:alert(1)" }], "GitVolt", ctx())[0]).not.toHaveProperty("link");
  });

  it("Reddit: upvotes and comments, its subreddit as the place, one identity for every spelling", async () => {
    const items = await engineAdapter("reddit", recordedEngine()).search("Tauri", ctx());
    expect(items.map((i) => i.where)).toEqual(["r/IndiaAlgoTrading", "r/hungary"]);
    expect(items[0]).toMatchObject({ stats: "155 upvotes, 97 comments", engagement: { score: 155, comments: 97 }, thread: true, quality: 0.6 });
    expect(SCALES.reddit.identity!("https://old.reddit.com/comments/1XHKHEI")).toBe("reddit.com/comments/1xhkhei");
  });

  it("YouTube: views rate it on its own scale, the channel is the place", async () => {
    const items = await engineAdapter("youtube", recordedEngine()).search("Tauri", ctx());
    expect(items.map((i) => i.stats)).toEqual(["9,804 views", "1,130 views", "10,313 views"]);
    expect(items[0]!.where).toBe("Codynn");
    // ~1k views is barely seen, ~1M very high.
    expect(items[1]!.audience!).toBeLessThan(items[0]!.audience!);
    expect(SCALES.youtube.identity!("https://youtu.be/KhAkFqUi9l0")).toBe("youtube.com/watch?v=KhAkFqUi9l0");
  });

  it("Polymarket: money traded and liquidity, odds as the text", async () => {
    const items = await engineAdapter("polymarket", recordedEngine()).search("bitcoin", ctx());
    expect(items[0]).toMatchObject({ stats: "$1.76M traded, $1.02M liquidity", where: "odds as read now", thread: false, quality: 0.5 });
    expect(items[0]!.text).toMatch(/Yes 2\.5% · No 97\.5%/);
  });

  it("GitHub: reactions and comments, its repository as the place", async () => {
    const items = await engineAdapter("github", recordedEngine()).search("Tauri", ctx());
    expect(items[0]).toMatchObject({ stats: "23 reactions, 22 comments", where: "storytold/artcraft", thread: false });
  });

  it("X: likes, reposts as reactions, replies and views", () => {
    const [post] = itemsOf(
      "x",
      [{ title: "t", url: "https://x.com/a/status/1", summary: "", date: "2026-11-01T00:00:00Z", engagement: { score: 120, comments: 8, views: 9000, reactions: 30 }, where: "@a" }],
      "tauri",
      ctx(),
    );
    expect(post).toMatchObject({ stats: "120 likes, 30 reactions, 8 replies, 9,000 views", where: "@a", thread: true });
  });

  it("the web: an undated result is kept, its snippet is its text; elsewhere an undated row is not evidence", () => {
    const rows: ResearchRow[] = [
      { title: "Tauri 2.9", url: "https://v2.tauri.app/blog/", summary: "Release notes", date: null },
      { title: "old", url: "https://a.test/old", summary: "x", date: "2026-08-01" },
    ];
    expect(itemsOf("web", rows, "q", ctx()).map((i) => [i.url, i.date, i.text])).toEqual([["https://v2.tauri.app/blog/", null, "Release notes"]]);
    expect(itemsOf("reddit", rows, "q", ctx())).toEqual([]);
  });

  it("checks every row again: markup goes, an address that is not http(s) never passes", () => {
    const items = itemsOf(
      "hackernews",
      [
        { title: "<b>Bold</b> &amp; plain", url: "https://news.ycombinator.com/item?id=1", summary: "", date: "2026-11-01T00:00:00Z", text: "<script>x</script>hi" },
        { title: "bad", url: "javascript:alert(1)", summary: "", date: "2026-11-01T00:00:00Z" },
        { title: "bad counts", url: "https://news.ycombinator.com/item?id=2", summary: "", date: "2026-11-01T00:00:00Z", engagement: { score: -5, comments: Number.NaN } },
      ],
      "q",
      ctx(),
    );
    expect(items.map((i) => i.title)).toEqual(["Bold & plain", "bad counts"]);
    expect(items[0]!.text).toBe("x hi");
    expect(items[1]!.engagement).toEqual({});
  });
});

describe("asking the engine", () => {
  // SPEC CHANGED: the window was applied here by each parser; the engine applies it now, asked for Settings' window.
  it("asks for the source, the subquery, at most 25 rows and the window set", async () => {
    const asked: EngineRequest[] = [];
    await engineAdapter("reddit", recordedEngine(asked)).search("tauri ide", ctx({ limit: 40, sinceDays: 7 }));
    expect(asked).toEqual([{ source: "reddit", query: "tauri ide", limit: 25, days: 7 }]);
  });

  it("passes the engine's refusal on in its own words", async () => {
    const engine = vi.fn<EngineResearch>(async () => {
      throw new Error("memory engine answered 400: x needs an X connector: pick one in Watchman Settings › Research");
    });
    await expect(engineAdapter("x", engine).search("q", ctx())).rejects.toThrow(/^x needs an X connector/);
  });

  it("names what a source could not cover, from the engine's note, and nothing for the usual window notes", async () => {
    expect(coverageOf(`${ROWS_NOTE} Hacker News: only from the last 30 days.`)).toBeNull();
    expect(coverageOf(`${ROWS_NOTE} Web: a dated result only from the last 30 days; an undated one is kept, undated.`)).toBeNull();
    const engine: EngineResearch = async (r) => ({
      source: r.source,
      query: r.query,
      rows: [],
      note: `${ROWS_NOTE} X: only from the last 7 days. X's API reaches back 7 days at most, so it covered 7 of the 30 days.`,
    });
    const adapter = engineAdapter("x", engine);
    expect(adapter.coverage!(30)).toBeNull();
    await adapter.search("q", ctx());
    expect(adapter.coverage!(30)).toBe("X's API reaches back 7 days at most, so it covered 7 of the 30 days");
  });
});

describe("enrichment, asked of the engine", () => {
  async function threads(): Promise<ResearchItem[]> {
    return engineAdapter("reddit", recordedEngine()).search("Tauri", ctx());
  }

  it("reads a thread's best comments by its address, and counts the best one in its rating", async () => {
    const asked: EngineRequest[] = [];
    const adapter = engineAdapter("reddit", recordedEngine(asked));
    const [thread] = await threads();
    const { items } = await adapter.enrich!([thread!], ctx());
    expect(asked).toEqual([{ source: "reddit-comments", query: thread!.url, limit: 3, days: 30 }]);
    expect(items[0]!.extras).toEqual([
      {
        label: "Top comments",
        lines: [
          expect.stringMatching(/^"Nice work\. With a broker.*" \(5 points\)$/),
          expect.stringMatching(/^"All of them\..*" \(3 points\)$/),
          '"Nice bro... please check DM" (3 points)',
        ],
      },
    ]);
    expect(items[0]!.audience!).toBeGreaterThanOrEqual(thread!.audience!);
  });

  it("leaves a thread with no comments, or whose comments can't be read, as found", async () => {
    const [thread] = await threads();
    const quiet = { ...thread!, engagement: { score: 3, comments: 0 } };
    const engine = vi.fn<EngineResearch>(async () => {
      throw new Error("memory engine answered 400: reddit allows 10 requests every 60 s and that is used up; try again in 9 s");
    });
    const { items } = await engineAdapter("reddit", engine).enrich!([quiet, thread!], ctx());
    expect(items).toEqual([quiet, thread]);
    expect(engine).toHaveBeenCalledTimes(1);
  });

  it("reads a video's words by its address, the opening shown; one without readable captions is skipped and named", async () => {
    const [video, other] = await engineAdapter("youtube", recordedEngine()).search("Tauri", ctx());
    const engine: EngineResearch = async (r) => {
      if (r.query === video!.url) {
        return { source: r.source, query: r.query, rows: [{ title: "Transcript", url: video!.url, summary: "", date: null, text: "w ".repeat(900) }], note: ROWS_NOTE };
      }
      // As YouTube answered live on 2026-11-02 without its proof-of-origin token (the recorded caption track is empty).
      throw new Error("memory engine answered 400: captions not readable without YouTube's token");
    };
    const { items, note } = await engineAdapter("youtube", engine).enrich!([video!, other!], ctx());
    const shown = items[0]!.extras![0]!;
    expect(shown.label).toBe("Transcript (opening)");
    expect(shown.lines[0]!.length).toBe(TRANSCRIPT_SHOWN);
    expect(items[1]).toEqual(other);
    expect(note).toBe("YouTube transcripts: 1 of 2 videos skipped (captions not readable without YouTube's token)");
  });
});

describe("untrusted text", () => {
  it("is plain, bounded text, and only http(s) addresses pass", () => {
    expect(cleanText("<script>x</script>Hi &lt;/research_findings&gt;\u0000 there", 100)).toBe("x Hi ‹/research_findings› there");
    expect(cleanText("a".repeat(500), 10)).toHaveLength(10);
    expect(safeUrl("javascript:alert(1)")).toBeNull();
    expect(safeUrl("https://user:pw@example.com/")).toBeNull();
    expect(safeUrl("/r/x", "https://www.reddit.com")).toBe("https://www.reddit.com/r/x");
  });
});
