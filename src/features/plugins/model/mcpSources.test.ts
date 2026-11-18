// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mcp_sources, retired_mcp_sources } from "../../../../src-tauri/memory-engine.json";

// The addresses are the settings file's, the one the engine wires: the test says
// what the model does with them, not what they are.
const DEFAULT_URL = mcp_sources[0].url;
const RETIRED = retired_mcp_sources[0];

const asked: Array<[string, unknown]> = [];
let answer: (command: string) => unknown = () => [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args?: unknown) => {
    // Its log lines (appLog) are not calls to a source.
    if (command === "app_log") return undefined;
    asked.push([command, args]);
    const value = answer(command);
    if (value instanceof Error) throw value;
    return value;
  }),
}));

const model = await import("./mcpSources");

const HOUR = model.NEWS_EVERY_MS;

describe("the TrendKia address (mcpSources.ts)", () => {
  afterEach(() => localStorage.clear());

  it("defaults to the settings file's list, and never to a retired address", () => {
    expect(model.DEFAULT_MCP_SOURCES.map((s) => s.url)).toEqual(mcp_sources.map((s) => s.url));
    expect(model.DEFAULT_MCP_SOURCES.some((s) => s.url === RETIRED.old)).toBe(false);
    expect(RETIRED.old).not.toBe(RETIRED.now);
  });

  it("reads a list saved with the wrong address as the right one, and leaves any other alone", () => {
    localStorage.setItem(
      "watchman.mcpSources",
      JSON.stringify([
        { id: RETIRED.name, label: "TrendKia news", url: RETIRED.old, enabled: true },
        { id: "other", label: "Other", url: "https://other.example/mcp", enabled: false },
      ]),
    );
    expect(model.loadMcpSources().map((s) => s.url)).toEqual([RETIRED.now, "https://other.example/mcp"]);
  });
});
const item = (title: string, topic: string, brief = {}) => ({
  title,
  url: `https://news.example.test/en/x/${title}`,
  category: "AI",
  topic,
  summary: "",
  why: "",
  forYou: "",
  question: "",
  answer: "",
  ...brief,
});

beforeEach(() => {
  localStorage.clear();
  asked.length = 0;
  answer = () => [];
});
afterEach(() => localStorage.clear());

// The owner, 2026-10-29: "news about my interests, not every chat but every hour".
describe("the MCP sources' news", () => {
  it("starts with TrendKia as the one source, switched on", () => {
    expect(model.loadMcpSources()).toEqual([
      { id: mcp_sources[0].name, label: mcp_sources[0].label, url: DEFAULT_URL, enabled: true },
    ]);
  });

  it("asks every source switched on for its categories and the interests, then not again within the hour", async () => {
    answer = (command) => (command === "mcp_source_categories" ? [] : [item("Flint", "coding")]);
    await model.refreshInterestNews(["coding", "movies"], 1_000);
    // The owner, 2026-11-05: interests only rank the news, so the general top news is fetched too.
    expect(asked).toEqual([
      ["mcp_source_categories", { url: DEFAULT_URL }],
      ["mcp_source_news", { url: DEFAULT_URL, topics: ["coding", "movies"], categories: [] }],
      ["mcp_source_latest", { url: DEFAULT_URL, topic: undefined, limit: 5 }],
    ]);
    await model.refreshInterestNews(["coding", "movies"], 1_000 + HOUR - 1);
    expect(asked).toHaveLength(3);
    await model.refreshInterestNews(["coding", "movies"], 1_000 + HOUR);
    expect(asked).toHaveLength(6);
  });

  it("holds the interests' articles first and the general news behind them, once each", async () => {
    answer = (command) =>
      command === "mcp_source_news" ? [item("Mine", "coding")] : command === "mcp_source_latest" ? [item("General", "latest"), item("Mine", "latest")] : [];
    const news = await model.refreshInterestNews(["coding"], 1_000);
    expect(news?.items.map((i) => i.title)).toEqual(["Mine", "General"]);
  });

  it("keeps the interests' articles when only the general news fails", async () => {
    answer = (command) => (command === "mcp_source_latest" ? new Error("down") : command === "mcp_source_news" ? [item("Mine", "coding")] : []);
    const news = await model.refreshInterestNews(["coding"], 1_000);
    expect(news?.items.map((i) => i.title)).toEqual(["Mine"]);
    expect(news?.error).toBeUndefined();
  });

  it("asks at once when the interests change", async () => {
    await model.refreshInterestNews(["coding"], 1_000);
    await model.refreshInterestNews(["coding", "movies"], 2_000);
    expect(asked.filter(([command]) => command === "mcp_source_news")).toHaveLength(2);
  });

  it("asks no source that is switched off", async () => {
    model.saveMcpSources(model.loadMcpSources().map((s) => ({ ...s, enabled: false })));
    await model.refreshInterestNews(["coding"], 1_000);
    expect(asked).toEqual([]);
  });

  it("keeps the headlines it holds when a fetch fails, and says why", async () => {
    answer = () => [item("Flint", "coding")];
    await model.refreshInterestNews(["coding"], 1_000);
    answer = () => new Error("Couldn't reach the MCP source");
    const after = await model.refreshInterestNews(["coding"], 1_000 + HOUR);
    expect(after?.items.map((i) => i.title)).toEqual(["Flint"]);
    expect(after?.error).toContain("Couldn't reach the MCP source");
  });

  it("hands the chat each headline with its brief as labelled lines, skipping parts it lacks", () => {
    const news = {
      at: 0,
      topics: ["coding"],
      items: [
        item("Flint", "coding", {
          summary: "A coding model.",
          why: "Automated research.",
          forYou: "A 40B model on modest hardware.",
          question: "What is it called?",
          answer: "Flint.",
        }),
        item("Bare", "coding"),
      ],
    };
    expect(model.interestHeadlines(news)).toEqual([
      "Flint (AI)\n  Summary: A coding model.\n  Why it happened: Automated research.\n" +
        "  What it means for you: A 40B model on modest hardware.\n  Q: What is it called? A: Flint.",
      "Bare (AI)",
    ]);
  });
});

// The owner, 2026-10-29: an interest is matched to the source's own categories
// by meaning, misspelt as people type it, not searched for word by word.
describe("interestCategories", () => {
  const offered = ["technology", "bollywood", "market", "ai-tools"];

  it("asks one interest at a time and keeps the first of the source's own names in each answer", async () => {
    const answers: Record<string, string> = {
      programing: "Technology. (Maybe market too.)",
      "watchng films": "cinema, so: Bollywood",
    };
    const ask = vi.fn(async (prompt: string) => answers[/"([^"]+)"/.exec(prompt)![1]!]!);
    const picked = await model.interestCategories(["programing", "watchng films"], offered, ask);
    expect(picked).toEqual(["technology", "bollywood"]);
    expect(ask).toHaveBeenCalledTimes(2);
    // Each was shown the interest as written and the list to pick from.
    expect(ask.mock.calls[0]![0]).toContain('"programing"');
    expect(ask.mock.calls[1]![0]).toContain('"watchng films"');
    expect(ask.mock.calls[0]![0]).toContain("technology, bollywood, market, ai-tools");
  });

  it("reads a name with a dash whole, and not a category that is only part of a word", async () => {
    expect(await model.interestCategories(["tools"], offered, async () => "ai-tools")).toEqual(["ai-tools"]);
    localStorage.clear();
    expect(await model.interestCategories(["money"], ["ai", "market"], async () => "supermarkets, said")).toEqual([]);
  });

  it("names a category once when two interests mean it", async () => {
    expect(await model.interestCategories(["coding", "Codig"], offered, async () => "technology")).toEqual(["technology"]);
  });

  it("asks once per set of interests and categories, then again when either changes", async () => {
    const ask = vi.fn(async () => "technology");
    await model.interestCategories(["Codig"], offered, ask);
    expect(await model.interestCategories(["Codig"], offered, ask)).toEqual(["technology"]);
    expect(ask).toHaveBeenCalledTimes(1);
    await model.interestCategories(["Codig"], [...offered, "science"], ask);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  // The reviewer, 2026-10-31: the source lists its categories in an order
  // that changes almost hourly, so the kept answer was never used.
  it("uses the kept answer when the source lists the same categories in another order", async () => {
    const ask = vi.fn(async () => "technology");
    await model.interestCategories(["Codig"], offered, ask);
    expect(await model.interestCategories(["Codig"], [...offered].reverse(), ask)).toEqual(["technology"]);
    expect(ask).toHaveBeenCalledTimes(1);
    // A category gone and another come is a different list.
    await model.interestCategories(["Codig"], [...offered.slice(1), "science"], ask);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("gives Incord Mini 120 s for a category, not a chat reply's five minutes", async () => {
    const { LOCAL_REPLY_TIMEOUT_MS } = await import("../../../integrations/harness/providers/local/localText");
    expect(model.CATEGORY_TIMEOUT_MS).toBe(120_000);
    expect(model.CATEGORY_TIMEOUT_MS).toBeLessThan(LOCAL_REPLY_TIMEOUT_MS);
    vi.useFakeTimers();
    let abortedAt: number | null = null;
    const start = Date.now();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener("abort", () => {
              abortedAt ??= Date.now() - start;
              reject(init.signal!.reason);
            });
          }),
      ),
    );
    try {
      // The model never answers: the question is given up at 120 s.
      const picked = model.interestCategories(["Codig"], offered);
      await vi.advanceTimersByTimeAsync(model.CATEGORY_TIMEOUT_MS - 1);
      expect(abortedAt).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(abortedAt).toBe(model.CATEGORY_TIMEOUT_MS);
      expect(await picked).toEqual([]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("picks none, and asks nothing, with no interests or no categories; none when the model fails", async () => {
    const ask = vi.fn(async () => "technology");
    expect(await model.interestCategories([], offered, ask)).toEqual([]);
    expect(await model.interestCategories(["Codig"], [], ask)).toEqual([]);
    expect(ask).not.toHaveBeenCalled();
    const failing = async () => {
      throw new Error("Incord Mini is not installed");
    };
    expect(await model.interestCategories(["Codig"], offered, failing)).toEqual([]);
  });

  it("keeps the interests it could match when another fails, and asks again next time", async () => {
    const ask = vi.fn(async (prompt: string) => {
      if (prompt.includes('"wachig movies"')) throw new Error("timed out");
      return "technology";
    });
    expect(await model.interestCategories(["Codig", "wachig movies"], offered, ask)).toEqual(["technology"]);
    await model.interestCategories(["Codig", "wachig movies"], offered, ask);
    expect(ask).toHaveBeenCalledTimes(4);
  });
});
