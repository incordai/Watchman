// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The owner, 2026-11-05: news is never skipped because of an empty profile.
// Without interests the refresh fetches the source's general top news; with
// interests it asks for theirs. The same line is logged once, not every 30 s.
const asked: Array<[string, Record<string, unknown> | undefined]> = [];
let answer: (command: string) => unknown = () => [];
let profile: unknown = { status: "none" };

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
    asked.push([command, args]);
    return answer(command);
  }),
}));
vi.mock("../../profile/model/userProfile", () => ({ loadProfile: vi.fn(async () => profile) }));

const model = await import("./mcpSources");

const headline = (n: number) => ({
  title: `General ${n}`,
  url: `https://news.example.org/en/world/g-${n}`,
  category: "world",
  topic: "latest",
  summary: "",
  why: "",
  forYou: "",
  question: "",
  answer: "",
});

const commands = () => asked.map(([command]) => command).filter((command) => command !== "app_log");
const logged = (event: string) => asked.filter(([command, args]) => command === "app_log" && args?.event === event);

beforeEach(() => {
  asked.length = 0;
  profile = { status: "none" };
  answer = (command) => (command === "mcp_source_latest" ? [headline(1), headline(2)] : []);
  localStorage.setItem("watchman.mcpSources", JSON.stringify([{ id: "wire", label: "Daily Wire", url: "https://news.example.org", enabled: true }]));
});

afterEach(() => {
  localStorage.clear();
});

describe("news with no interests", () => {
  it("fetches the source's general top news instead of skipping", async () => {
    const news = await model.refreshInterestNews([], 1_000);
    expect(commands()).toEqual(["mcp_source_latest"]);
    expect(asked.find(([command]) => command === "mcp_source_latest")?.[1]).toEqual({ url: "https://news.example.org", topic: undefined, limit: 5 });
    expect(news?.topics).toEqual([]);
    expect(news?.items.map((item) => item.title)).toEqual(["General 1", "General 2"]);
    expect(model.interestHeadlines(news)[0]).toBe("General 1 (world)");
  });

  it("asks again only after an hour, and at once when interests appear", async () => {
    await model.refreshInterestNews([], 1_000);
    await model.refreshInterestNews([], 1_000 + model.NEWS_EVERY_MS - 1);
    expect(commands()).toEqual(["mcp_source_latest"]);
    await model.refreshInterestNews([], 1_000 + model.NEWS_EVERY_MS);
    expect(commands()).toEqual(["mcp_source_latest", "mcp_source_latest"]);
    await model.refreshInterestNews(["coding"], 1_000 + model.NEWS_EVERY_MS + 1);
    expect(commands()).toContain("mcp_source_news");
  });

  it("tells why when the source could not be reached, and keeps what it held", async () => {
    await model.refreshInterestNews([], 1_000);
    answer = () => {
      throw new Error("could not reach it");
    };
    const next = await model.refreshInterestNews([], 1_000 + model.NEWS_EVERY_MS);
    expect(next?.items.map((item) => item.title)).toEqual(["General 1", "General 2"]);
    expect(next?.error).toContain("Daily Wire: Error: could not reach it");
  });

  it("is run by the background tick for a profile with no interests, and for none at all", async () => {
    profile = { status: "none" };
    await model.refreshNewsWhenDue();
    expect(commands()).toEqual(["mcp_source_latest"]);
    localStorage.removeItem("watchman.interestNews");
    asked.length = 0;
    profile = { status: "saved", profile: { interests: [] } };
    await model.refreshNewsWhenDue();
    expect(commands()).toEqual(["mcp_source_latest"]);
  });

  it("logs that no source is on once, not on every tick", async () => {
    localStorage.setItem("watchman.mcpSources", JSON.stringify([{ id: "wire", label: "Daily Wire", url: "https://news.example.org", enabled: false }]));
    for (let i = 0; i < 4; i++) await model.refreshNewsWhenDue();
    expect(commands()).toEqual([]);
    expect(logged("news.skip")).toHaveLength(1);
  });
});
