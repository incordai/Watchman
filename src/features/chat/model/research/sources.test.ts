import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { githubSearchUrl, parseGitHub } from "./sources/github";
import { hackerNewsUrl, parseHackerNews } from "./sources/hackernews";
import { parsePolymarket, polymarketAdapter } from "./sources/polymarket";
import { parseRedditSearch, redditAdapter, redditSearchUrl } from "./sources/reddit";
import { parseRedditComments, redditCommentsUrl } from "./sources/redditComments";
import { parseWebResults, snippetDate } from "./sources/web";
import { parseYouTube, youtubeSearchUrl } from "./sources/youtube";
import { captionText, captionTracks, captionTranscript } from "./sources/youtubeTranscript";
import { cleanText, safeUrl } from "./text";

/*
 * Each source adapter against a response recorded live through the web
 * reader's raw mode on 2026-11-02 (__fixtures__, trimmed to a few items,
 * shapes untouched; recorded by .claude/temp/record-fixtures.mjs). No network.
 */

const fixture = (name: string) => readFileSync(join(__dirname, "__fixtures__", name), "utf8");
const json = (name: string): unknown => JSON.parse(fixture(name));
/** When the fixtures were recorded. */
const NOW = Date.parse("2026-11-02T18:00:00Z");
const DAY = 86_400_000;

describe("Hacker News (Algolia)", () => {
  it("reads stories with points, comments, the discussion address and the story's own link", () => {
    const items = parseHackerNews(json("hackernews-search.json"), "tauri", NOW, 30);
    expect(items).toHaveLength(5);
    expect(items[0]).toMatchObject({
      source: "hackernews",
      url: "https://news.ycombinator.com/item?id=50097549",
      title: "Show HN: GitVolt, open source fast Git GUI (Tauri/CEF)",
      date: "2026-10-15T00:25:59Z",
      engagement: { score: 4, comments: 0 },
      link: "https://gitvolt.com/",
      rank: 0,
      stats: "4 points, 0 comments",
    });
    expect(items.find((i) => i.engagement.score === 1)!.stats).toBe("1 point, 0 comments");
  });

  it("drops stories older than the window, whatever window is set", () => {
    // 7 days back from Nov 2 is Oct 26: only the Oct 28 story is inside.
    expect(parseHackerNews(json("hackernews-search.json"), "tauri", NOW, 7).map((i) => i.date)).toEqual([
      "2026-10-28T23:44:50Z",
    ]);
    // A month later every story is out of a 30-day window.
    expect(parseHackerNews(json("hackernews-search.json"), "tauri", NOW + 31 * DAY, 30)).toEqual([]);
  });

  it("asks Algolia for stories since the window's start", () => {
    const url = new URL(hackerNewsUrl("tauri", NOW, 14, 15));
    expect(url.searchParams.get("numericFilters")).toBe(`created_at_i>${Math.floor((NOW - 14 * DAY) / 1000)}`);
    expect(url.searchParams.get("tags")).toBe("story");
  });
});

describe("Reddit (server-rendered search fragment)", () => {
  it("reads each post's title, permalink, subreddit, time, votes and comments", () => {
    const items = parseRedditSearch(fixture("reddit-search.html"), "tauri", NOW, 30);
    expect(items.map((i) => i.native)).toEqual(["1xhkhei", "1xjign1"]);
    const algo = items.find((i) => i.native === "1xhkhei")!;
    expect(algo).toMatchObject({
      source: "reddit",
      url: "https://www.reddit.com/r/IndiaAlgoTrading/comments/1xhkhei/this_is_the_analytics_application_i_built_based/",
      where: "r/IndiaAlgoTrading",
      date: "2026-10-28T10:34:58.833000+0000",
      engagement: { score: 155, comments: 97 },
    });
    expect(algo.title).toContain("Rust+Tauri");
    // The adapter rates and words its own counts; nothing downstream knows Reddit's scale.
    expect(algo.stats).toBe("155 upvotes, 97 comments");
    expect(algo.audience).toBeGreaterThan(40);
    expect(algo.thread).toBe(true);
    // Every post appears once, though the fragment repeats its tracker per part.
    expect(new Set(items.map((i) => i.native)).size).toBe(items.length);
  });

  it("drops posts outside the window", () => {
    // The fragment holds posts from Oct 2, Oct 28 and Oct 30. Thirty days back
    // from Nov 2 drops Oct 2 (above); 90 days keeps all three; 5 days only Oct 30.
    const ids = (days: number) => parseRedditSearch(fixture("reddit-search.html"), "tauri", NOW, days).map((i) => i.native);
    expect(ids(90)).toEqual(["1xhkhei", "1wvojri", "1xjign1"]);
    expect(ids(5)).toEqual(["1xjign1"]);
  });

  it("calls a block page what it is instead of finding nothing", () => {
    expect(() => parseRedditSearch("<body class=theme-beta><div><style>.theme-light{}</style></div></body>", "x", NOW, 30)).toThrow(
      /no search results/,
    );
  });

  it("matches Reddit's own time filter to the window", () => {
    expect(new URL(redditSearchUrl("tauri", 7)).searchParams.get("t")).toBe("week");
    expect(new URL(redditSearchUrl("tauri", 30)).searchParams.get("t")).toBe("month");
    expect(new URL(redditSearchUrl("tauri", 90)).searchParams.get("t")).toBe("year");
  });

  it("reads a thread's comments, best first, as plain text", () => {
    const comments = parseRedditComments(fixture("reddit-comments.html"));
    expect(comments.length).toBeGreaterThanOrEqual(3);
    expect(comments[0]!.score).toBe(5);
    expect(comments.map((c) => c.score)).toEqual([...comments.map((c) => c.score)].sort((a, b) => b - a));
    for (const c of comments) expect(c.text).not.toMatch(/[<>]/);
    expect(redditCommentsUrl("IndiaAlgoTrading", "1xhkhei")).toBe(
      "https://www.reddit.com/svc/shreddit/comments/r/IndiaAlgoTrading/t3_1xhkhei",
    );
    expect(redditCommentsUrl("../etc", "1xhkhei")).toBeNull();
  });

  it("enriches its threads with their best comments, through the adapter", async () => {
    const [thread] = parseRedditSearch(fixture("reddit-search.html"), "tauri", NOW, 30);
    const asked: string[] = [];
    const { items } = await redditAdapter.enrich!([thread!], {
      fetchRaw: async (url) => (asked.push(url), fixture("reddit-comments.html")),
      now: NOW,
      sinceDays: 30,
      depth: "default",
      limit: 10,
    });
    expect(asked).toEqual(["https://www.reddit.com/svc/shreddit/comments/r/IndiaAlgoTrading/t3_1xhkhei"]);
    expect(items[0]!.extras![0]!.label).toBe("Top comments");
    expect(items[0]!.extras![0]!.lines[0]).toMatch(/^".+" \(5 points\)$/);
  });
});

describe("YouTube (results page)", () => {
  it("reads videos with title, channel, views and an age turned into a date", () => {
    const items = parseYouTube(fixture("youtube-results.html"), "tauri", NOW, 30);
    expect(items.length).toBeGreaterThan(0);
    expect(items[0]).toMatchObject({
      source: "youtube",
      url: "https://www.youtube.com/watch?v=KhAkFqUi9l0",
      title: "Tauri for Beginners: Build a Desktop App in Rust",
      engagement: { views: 9804 },
      where: "Codynn",
    });
    // "2w ago" is 14 days before the run.
    expect(items[0]!.date).toBe(new Date(NOW - 14 * DAY).toISOString());
  });

  it("drops videos older than the window", () => {
    expect(parseYouTube(fixture("youtube-results.html"), "tauri", NOW, 7).map((i) => i.url)).not.toContain(
      "https://www.youtube.com/watch?v=KhAkFqUi9l0",
    );
    expect(new URL(youtubeSearchUrl("tauri", 7)).searchParams.get("sp")).toBe("EgIIAw==");
    expect(new URL(youtubeSearchUrl("tauri", 30)).searchParams.get("sp")).toBe("EgIIBA==");
  });

  it("finds the caption tracks a watch page names, English first", () => {
    const tracks = captionTracks(fixture("youtube-watch-captions.html"));
    expect(tracks).toHaveLength(3);
    expect(tracks[0]!.lang).toBe("en");
    for (const t of tracks) expect(t.url.startsWith("https://www.youtube.com/api/timedtext")).toBe(true);
  });

  it("skips and names a video whose caption track answers empty, as YouTube did live", async () => {
    const pages: Record<string, string> = {};
    const fetchRaw = async (url: string) => {
      pages[url] = "";
      return url.includes("/watch?") ? fixture("youtube-watch-captions.html") : fixture("youtube-caption-track.txt");
    };
    expect(await captionTranscript("KhAkFqUi9l0", fetchRaw)).toEqual({
      missing: "captions not readable without YouTube's token",
    });
    expect(Object.keys(pages).some((u) => u.includes("fmt=json3"))).toBe(true);
    expect(await captionTranscript("KhAkFqUi9l0", async () => "<html>no tracks</html>")).toEqual({ missing: "no captions" });
  });

  it("turns a caption body into plain text, timestamps dropped", () => {
    // YouTube's json3 caption format (events of timed segments); not reachable live without a token.
    const body = JSON.stringify({
      events: [
        { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: "Today we build" }, { utf8: " a Tauri app" }] },
        { tStartMs: 2000, segs: [{ utf8: "\n" }] },
        { tStartMs: 2100, segs: [{ utf8: "with <b>Rust</b>." }] },
      ],
    });
    expect(captionText(body)).toBe("Today we build a Tauri app with Rust .");
    expect(captionText('<transcript><text start="0.5" dur="2">Hello &amp;amp; welcome</text></transcript>')).toBe(
      "Hello & welcome",
    );
    expect(captionText("")).toBe("");
  });
});

describe("Polymarket (gamma public search)", () => {
  it("reads open markets with their odds and money traded in the window", () => {
    const items = parsePolymarket(json("polymarket-search.json"), "bitcoin", NOW, 30);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      source: "polymarket",
      url: "https://polymarket.com/event/what-price-will-bitcoin-hit-in-november-2026",
      title: "What price will Bitcoin hit in November?",
      date: new Date(NOW).toISOString(),
    });
    expect(items[0]!.engagement.volume).toBeCloseTo(1761376.01666);
    expect(items[0]!.text).toMatch(/Will Bitcoin reach \$\d[\d,]* in November\? Yes \d+\.\d% · No \d+\.\d%/);
  });

  it("asks for at most five events: fifteen ran past the reader's 1 MB cut live (1.9 MB)", async () => {
    let asked = "";
    const ctx = { now: NOW, sinceDays: 30, depth: "deep" as const, limit: 25 };
    const items = await polymarketAdapter.search("bitcoin", {
      ...ctx,
      fetchRaw: async (url) => ((asked = url), fixture("polymarket-search.json")),
    });
    expect(new URL(asked).searchParams.get("limit_per_type")).toBe("5");
    expect(items[0]!.stats).toMatch(/^\$1\.76M traded, \$1\.02M liquidity$/);
  });

  it("drops a market that is closed or saw no money in the window", () => {
    const data = json("polymarket-search.json") as { events: Record<string, unknown>[] };
    const quiet = { events: [{ ...data.events[0], volume1mo: 0 }, { ...data.events[1], closed: true }] };
    expect(parsePolymarket(quiet, "bitcoin", NOW, 30)).toEqual([]);
  });
});

describe("GitHub (issue search)", () => {
  it("reads issues with reactions, comments and their repository", () => {
    const items = parseGitHub(json("github-issues.json"), "tauri", NOW, 30);
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      source: "github",
      url: "https://github.com/storytold/artcraft/issues/2002",
      title: "Linux Support",
      date: "2026-10-08T18:20:50Z",
      engagement: { comments: 22, reactions: 23 },
      where: "storytold/artcraft",
    });
  });

  it("drops issues opened before the window and asks GitHub for the window only", () => {
    // 14 days back is Oct 19: only the Oct 20 issue is inside.
    expect(parseGitHub(json("github-issues.json"), "tauri", NOW, 14).map((i) => i.date)).toEqual(["2026-10-20T20:46:50Z"]);
    expect(new URL(githubSearchUrl("tauri", NOW, 14, 10)).searchParams.get("q")).toBe("tauri created:>=2026-10-19");
  });

  it("names GitHub's refusal (rate limit) instead of finding nothing", () => {
    expect(() => parseGitHub({ message: "API rate limit exceeded for 1.2.3.4." }, "x", NOW, 30)).toThrow(/rate limit/);
  });
});

describe("the web (reader search)", () => {
  const found = {
    engine: "DuckDuckGo",
    results: [
      { title: "Tauri 2.9 released", url: "https://v2.tauri.app/blog/", snippet: "Oct 28, 2026 — Tauri 2.9 ships…" },
      { title: "Old Tauri post", url: "https://example.com/old", snippet: "Jan 3, 2025 — Tauri 1.0…" },
      { title: "Tauri docs", url: "https://v2.tauri.app/start/", snippet: "Build smaller, faster apps." },
      { title: "Not the web", url: "javascript:alert(1)", snippet: "" },
    ],
  };

  it("keeps dated results inside the window and undated ones, marked undated; drops the rest", () => {
    const items = parseWebResults(found, "tauri", NOW, 30);
    expect(items.map((i) => [i.url, i.date])).toEqual([
      ["https://v2.tauri.app/blog/", "2026-10-28T00:00:00.000Z"],
      ["https://v2.tauri.app/start/", null],
    ]);
    expect(snippetDate("2026-10-30 · release notes")).toBe("2026-10-30T00:00:00.000Z");
    expect(snippetDate("No date here")).toBeNull();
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
