// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const asked: Array<[string, unknown]> = [];
let answer: (command: string) => unknown = () => [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args?: unknown) => {
    asked.push([command, args]);
    const value = answer(command);
    if (value instanceof Error) throw value;
    return value;
  }),
}));

const model = await import("./mcpSources");

const HOUR = model.NEWS_EVERY_MS;
const item = (title: string, topic: string, brief = {}) => ({
  title,
  url: `https://trendkia.com/en/x/${title}`,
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
      { id: "trendkia", label: "TrendKia news", url: "https://mcp.trendkia.com/mcp", enabled: true },
    ]);
  });

  it("asks every source switched on for the interests, then not again within the hour", async () => {
    answer = () => [item("Flint", "coding")];
    await model.refreshInterestNews(["coding", "movies"], 1_000);
    expect(asked).toEqual([
      ["mcp_source_news", { url: "https://mcp.trendkia.com/mcp", topics: ["coding", "movies"] }],
    ]);
    await model.refreshInterestNews(["coding", "movies"], 1_000 + HOUR - 1);
    expect(asked).toHaveLength(1);
    await model.refreshInterestNews(["coding", "movies"], 1_000 + HOUR);
    expect(asked).toHaveLength(2);
  });

  it("asks at once when the interests change", async () => {
    await model.refreshInterestNews(["coding"], 1_000);
    await model.refreshInterestNews(["coding", "movies"], 2_000);
    expect(asked).toHaveLength(2);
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
