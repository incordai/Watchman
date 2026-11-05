import { describe, expect, it } from "vitest";
import { asksForNews, lookupChatNews, newsArticleLine, newsFailureNotice, newsPromptBlock, newsTopic } from "./chatNews";
import { buildChatPrompt, plainChatTurns, NEWS_ASKED_HEADING } from "./chatPrompt";
import type { McpSource, NewsItem } from "../../plugins/model/mcpSources";

const trendkia: McpSource = { id: "trendkia", label: "TrendKia news", url: "https://mcp.trendkia.com", enabled: true };

const article = (n: number, over: Partial<NewsItem> = {}): NewsItem => ({
  title: `Headline ${n}`,
  url: `https://trendkia.com/en/world/story-${n}`,
  category: "world",
  topic: "latest",
  summary: `Summary ${n}`,
  why: "",
  forYou: "",
  question: "",
  answer: "",
  ...over,
});

// The owner, 2026-11-05: asked for any news, a chat reply said it had no access.
describe("which messages ask for news", () => {
  it("knows an ask for news in English and Hindi, and nothing else", () => {
    for (const asked of ["any news?", "What's the latest news in India", "show me the headlines", "what's happening today", "Breaking: anything?", "आज की खबर क्या है", "ताज़ा समाचार"]) {
      expect(asksForNews(asked), asked).toBe(true);
    }
    for (const other of ["fix my newsletter code", "what is the latest version of react", "write a poem", "renewsed"]) {
      expect(asksForNews(other), other).toBe(false);
    }
  });

  it("takes the subject out of the asking, and names none for news in general", () => {
    expect(newsTopic("any news?")).toBeUndefined();
    expect(newsTopic("What is the latest news today?")).toBeUndefined();
    expect(newsTopic("any news about Rahul Gandhi today?")).toBe("rahul gandhi");
    expect(newsTopic("give me news on artificial intelligence")).toBe("artificial intelligence");
    // A long message is not one subject: the latest news, not a search for all of it.
    expect(newsTopic("can you tell me the news about the cricket match and the weather and the stock market crash")).toBeUndefined();
  });
});

describe("asking the news source for a message", () => {
  it("asks nothing for a message that is not about news, or when no source is on", async () => {
    const calls: unknown[] = [];
    const ask = async (...args: unknown[]) => (calls.push(args), [article(1)]);
    expect(await lookupChatNews({ text: "write me a poem", sources: [trendkia], ask })).toBeNull();
    expect(await lookupChatNews({ text: "any news?", sources: [{ ...trendkia, enabled: false }], ask })).toBeNull();
    expect(await lookupChatNews({ text: "any news?", sources: [{ ...trendkia, url: "  " }], ask })).toBeNull();
    expect(await lookupChatNews({ text: "any news?", sources: [], ask })).toBeNull();
    expect(calls).toEqual([]);
  });

  it("hands over the articles with their links, the subject searched when it names one", async () => {
    const asked: unknown[][] = [];
    const ask = async (...args: unknown[]) => (asked.push(args), [article(1), article(2)]);
    const news = await lookupChatNews({ text: "any news about AI?", sources: [trendkia], ask });
    expect(asked).toEqual([["https://mcp.trendkia.com", "ai", 5]]);
    expect(news?.articles.map((a) => a.url)).toEqual(["https://trendkia.com/en/world/story-1", "https://trendkia.com/en/world/story-2"]);
    expect(news?.failures).toEqual([]);
    await lookupChatNews({ text: "any news?", sources: [trendkia], ask });
    expect(asked[1]).toEqual(["https://mcp.trendkia.com", undefined, 5]);
  });

  it("keeps an article that two sources both gave once", async () => {
    const other: McpSource = { ...trendkia, id: "other", label: "Other", url: "https://other.example" };
    const ask = async (url: string) => (url.includes("other") ? [article(2), article(3)] : [article(1), article(2)]);
    const news = await lookupChatNews({ text: "any news?", sources: [trendkia, other], ask });
    expect(news?.articles.map((a) => a.title).sort()).toEqual(["Headline 1", "Headline 2", "Headline 3"]);
  });

  it("says why a source gave none, whether it failed, had nothing or took too long", async () => {
    const failed = await lookupChatNews({
      text: "any news?",
      sources: [trendkia],
      ask: async () => {
        throw new Error("could not reach https://mcp.trendkia.com (connection refused)");
      },
    });
    expect(failed?.articles).toEqual([]);
    expect(failed?.failures).toEqual(["TrendKia news: could not reach https://mcp.trendkia.com (connection refused)"]);
    expect(newsFailureNotice(failed!)).toEqual({
      title: "The news source could not give news",
      detail: "TrendKia news: could not reach https://mcp.trendkia.com (connection refused)",
    });

    const empty = await lookupChatNews({ text: "any news?", sources: [trendkia], ask: async () => [] });
    expect(empty?.failures).toEqual(["TrendKia news: it had no articles to give"]);

    const slow = await lookupChatNews({ text: "any news?", sources: [trendkia], ask: () => new Promise(() => undefined), timeoutMs: 20 });
    expect(slow?.failures).toEqual(["TrendKia news: it took too long to answer"]);
  });

  it("shows no failure to the owner when an article came", async () => {
    const mixed = await lookupChatNews({
      text: "any news?",
      sources: [trendkia, { ...trendkia, id: "b", label: "B", url: "https://b.example" }],
      ask: async (url: string) => {
        if (url.includes("b.example")) throw new Error("down");
        return [article(1)];
      },
    });
    expect(mixed?.articles).toHaveLength(1);
    expect(mixed?.failures).toEqual(["B: down"]);
    expect(newsFailureNotice(mixed!)).toBeNull();
  });
});

describe("what a model is told about the news", () => {
  const base = { history: [], message: "any news?", memory: [] };

  it("gives every model with a prompt the articles, with links, from TrendKia, and no claim of no access", () => {
    const news = { articles: [article(1, { summary: "A thing happened." })], failures: [] };
    const prompt = buildChatPrompt({ ...base, newsBlock: newsPromptBlock(news) });
    expect(prompt).toContain("- Headline 1 (world): https://trendkia.com/en/world/story-1\n  Summary: A thing happened.");
    expect(prompt).toContain("link every article you use as a Markdown link");
    expect(prompt).toContain("Do not say you have no access to news");
    expect(prompt.indexOf("Headline 1")).toBeLessThan(prompt.indexOf("User: any news?"));
  });

  it("tells a model plainly when the source gave none, and why", () => {
    const block = newsPromptBlock({ articles: [], failures: ["TrendKia news: could not reach it"] });
    expect(block).toContain("did not give any: TrendKia news: could not reach it.");
    expect(block).toContain("say plainly that TrendKia could not give news right now and why");
    expect(block).toContain("do not make up stories");
  });

  it("adds nothing for a message that is not about news", () => {
    expect(newsPromptBlock(null)).toBe("");
    expect(buildChatPrompt({ ...base, newsBlock: newsPromptBlock(null) })).not.toContain("TrendKia");
  });

  it("puts the link on the article's first line, so a model that is given only headlines still has it", () => {
    expect(newsArticleLine(article(7, { category: "", summary: "", why: "Because.", forYou: "It matters." }))).toBe(
      "Headline 7: https://trendkia.com/en/world/story-7\n  Why it happened: Because.\n  What it means for you: It matters.",
    );
  });
});

describe("Incord Mini, which has no prompt but a small system turn", () => {
  const owner = { name: "Ravi", about: "", dob: "" };
  const news = [1, 2, 3].map((n) => newsArticleLine(article(n)));

  it("is given the articles it was asked for, headed so it tells them with their links", () => {
    const system = plainChatTurns([], "any news?", { owner, news, newsAsked: true })[0]!.content;
    expect(system).toContain(`${NEWS_ASKED_HEADING}\n- Headline 1 (world): https://trendkia.com/en/world/story-1`);
    expect(system).toContain("story-3");
  });

  it("is told when the source gave none, and not to claim it has no access", () => {
    const system = plainChatTurns([], "any news?", { owner, newsFailure: "TrendKia news: could not reach it" })[0]!.content;
    expect(system).toContain("could not give any right now (TrendKia news: could not reach it)");
    expect(system).toContain("Do not say you have no access to news");
  });

  it("keeps the articles when the engine's limit is tight, giving up memory and the profile first", () => {
    const memory = ["an old chat about cooking pasta in a big pot with salt", "an old chat about a trip to Lisbon by train", "an old chat about the Rust borrow checker"];
    const chat = { owner: { name: "Ravi", about: "likes films and long walks", dob: "" }, memory, news, newsAsked: true };
    // Every limit from roomy to tight: with news asked for, memory is always gone before the news is.
    const cut = (newsAsked: boolean) =>
      Array.from({ length: 41 }, (_, i) => 400 - i * 5).map((maxPromptTokens) => {
        const system = plainChatTurns([], "any news?", { ...chat, newsAsked, maxPromptTokens })[0]!.content;
        return { news: system.includes("story-1"), memory: system.includes("Lisbon") };
      });
    const asked = cut(true);
    expect(asked.some((held) => held.news && !held.memory), "a limit that leaves the news without the memory").toBe(true);
    expect(asked.some((held) => held.memory && !held.news)).toBe(false);
    // The same cuts for a message that did not ask for news give the news up before the memory.
    const unasked = cut(false);
    expect(unasked.some((held) => held.memory && !held.news), "a limit that leaves the memory without the news").toBe(true);
    expect(unasked.some((held) => held.news && !held.memory)).toBe(false);
  });
});
