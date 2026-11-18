// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { clusters, fuse, normalizeUrl } from "./fusion";
import {
  enrichmentOrder,
  groundingVerdict,
  markKeepers,
  recency,
  scoreCandidates,
  selectRanked,
  UNDATED_RECENCY,
} from "./scoring";
import { SCALES } from "./sources/engine";
import { planTopic, primaryEntity, topicFromQuestion } from "./topic";
import type { ResearchItem } from "./types";

const NOW = Date.parse("2026-11-02T18:00:00Z");
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
// SPEC CHANGED: the address identities live with each source's scale (sources/engine.ts) since the engine reads them.
const identities = [SCALES.reddit, SCALES.hackernews, SCALES.youtube].map((s) => s.identity!.bind(s));

function item(over: Partial<ResearchItem>): ResearchItem {
  return {
    source: "reddit",
    url: "https://www.reddit.com/r/x/comments/abc/t/",
    title: "",
    text: "",
    date: ago(2),
    engagement: {},
    audience: 0,
    quality: 0.6,
    thread: true,
    stats: "",
    query: "tauri",
    rank: 0,
    ...over,
  };
}

describe("planner: primary entity and intent", () => {
  it("strips the intent modifier from the entity and fans out paraphrased subqueries", () => {
    expect(primaryEntity("Hermes Agent use cases")).toBe("Hermes Agent");
    expect(primaryEntity("Tauri 2 review?")).toBe("Tauri 2");
    const plan = planTopic("Tauri 2 production use", "q", "deep");
    expect(plan).toMatchObject({ entity: "Tauri 2", intent: "experience" });
    expect(plan.subqueries).toEqual([
      { query: "Tauri 2", primary: true },
      { query: "Tauri 2 experience", primary: false },
      { query: "Tauri 2 workflow", primary: false },
    ]);
  });

  it("splits a comparison into its sides, each of which grounds", () => {
    const plan = planTopic("Tauri vs Electron", "q", "deep");
    expect(plan.intent).toBe("comparison");
    expect(plan.entities).toEqual(["Tauri", "Electron"]);
    expect(plan.subqueries.map((s) => s.query)).toEqual(["Tauri vs Electron", "Tauri", "Electron"]);
  });

  it("adds an odds subquery for a prediction, and caps subqueries by depth", () => {
    expect(planTopic("US election odds", "q", "default").subqueries.map((s) => s.query)).toEqual([
      "US election",
      "US election odds",
    ]);
    expect(planTopic("Tauri 2 review", "q", "quick").subqueries).toHaveLength(1);
  });

  it("boils the question down when the planner named no topic", () => {
    expect(topicFromQuestion("What are people saying about Tauri 2 lately?")).toBe("Tauri 2");
    expect(planTopic(null, "What do folks think of Bun's new release?").entity).toBe("Bun's release");
  });
});

describe("fusion", () => {
  it("is one candidate per thing, whatever the address's spelling", () => {
    expect(normalizeUrl("https://old.reddit.com/r/tauri/comments/1ABC/some_title/?utm_source=x", identities)).toBe(
      "reddit.com/comments/1abc",
    );
    expect(normalizeUrl("https://www.reddit.com/comments/1abc", identities)).toBe("reddit.com/comments/1abc");
    expect(normalizeUrl("https://youtu.be/KhAkFqUi9l0?si=x", identities)).toBe(
      normalizeUrl("https://m.youtube.com/watch?v=KhAkFqUi9l0&t=3", identities),
    );
    expect(normalizeUrl("http://example.com/post/#top")).toBe(normalizeUrl("https://www.example.com/post?utm_medium=rss"));
  });

  it("merges copies from every stream, keeps the richer copy and the best counts, and sums rank evidence", () => {
    const thin = item({ title: "Tauri thread", engagement: { score: 10, comments: 3 }, audience: 30, rank: 4 });
    const rich = item({
      url: "https://old.reddit.com/r/x/comments/abc/t",
      title: "Tauri thread",
      query: "tauri experience",
      engagement: { score: 7 },
      audience: 20,
      extras: [{ label: "Top comments", lines: ['"Works well on Linux" (9 points)'] }],
      rank: 0,
    });
    const other = item({ url: "https://www.reddit.com/r/x/comments/zzz/u/", title: "Other" });
    const fused = fuse([thin, rich, other], identities);
    expect(fused).toHaveLength(2);
    expect(fused[0]!.item.extras).toEqual(rich.extras);
    expect(fused[0]!.item.engagement).toEqual({ score: 10, comments: 3 });
    expect(fused[0]!.item.audience).toBe(30);
    expect(fused[0]!.copies.map((c) => c.query)).toEqual(["tauri", "tauri experience"]);
    expect(fused[0]!.rrf).toBeCloseTo(1 / 65 + 1 / 61);
  });

  it("clusters a post with the page it links to", () => {
    const hn = item({ source: "hackernews", url: "https://news.ycombinator.com/item?id=1", link: "https://gitvolt.com/", title: "Show HN: GitVolt" });
    const page = item({ source: "web", url: "https://www.gitvolt.com", title: "GitVolt – a fast Git GUI", thread: false });
    const scored = scoreCandidates(fuse([hn, page], identities), planTopic("GitVolt", "q"), NOW, 30);
    const groups = clusters(scored, identities);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.also).toHaveLength(1);
  });
});

describe("entity grounding", () => {
  it("keys on the entity's head word, not the whole phrase", () => {
    expect(groundingVerdict("tauri ships 2.9 with a new updater", "Tauri desktop framework")).toBe(true);
    expect(groundingVerdict("electron 39 is out", "Tauri desktop framework")).toBe(false);
  });

  it("never demotes when the head is too short or generic to test", () => {
    expect(groundingVerdict("rust release notes", "Go")).toBeNull();
    expect(groundingVerdict("anything at all", "AI tools")).toBeNull();
    // A long topic with a generic head anchors on a strong later word.
    expect(groundingVerdict("the new diffusion models", "AI image diffusion models")).toBe(true);
    expect(groundingVerdict("cooking recipes", "AI image diffusion models")).toBe(false);
  });

  it("demotes an off-entity item decisively: top engagement cannot carry it past an on-entity one", () => {
    // Both match the topic equally well ("updater" / "Tauri"); only one names the entity.
    const plan = planTopic("Tauri updater", "q");
    const viral = item({ url: "https://www.reddit.com/r/a/comments/v1/x/", title: "Electron updater rewrite ships", audience: 100 });
    const onTopic = item({ url: "https://www.reddit.com/r/a/comments/t1/x/", title: "Tauri 2.9 is out", audience: 5 });
    const [v, t] = scoreCandidates(fuse([viral, onTopic], identities), plan, NOW, 30);
    expect(v!.grounded).toBe(false);
    expect(t!.grounded).toBe(true);
    expect(t!.score).toBeGreaterThan(v!.score);
  });

  it("counts what enrichment read: a thread naming the entity only in its comments is on topic", () => {
    const plan = planTopic("Tauri", "q");
    const thread = item({ title: "Which desktop framework?", extras: [{ label: "Top comments", lines: ['"Tauri, easily" (40 points)'] }] });
    expect(scoreCandidates(fuse([thread]), plan, NOW, 30)[0]!.grounded).toBe(true);
  });
});

describe("scoring", () => {
  it("weights recency by the window: newest highest, the window's edge lowest, undated low", () => {
    expect(recency(ago(0), NOW, 30)).toBe(90);
    expect(recency(ago(30), NOW, 30)).toBe(10);
    expect(recency(ago(7), NOW, 7)).toBe(10);
    // The same 7-day-old item is fresher in a 90-day window than in a 14-day one.
    expect(recency(ago(7), NOW, 90)).toBeGreaterThan(recency(ago(7), NOW, 14));
    expect(recency(null, NOW, 30)).toBe(UNDATED_RECENCY);
  });

  it("ranks relevance first, then audience and recency", () => {
    const plan = planTopic("Tauri updater", "q");
    const exact = item({ url: "https://a.example/1", title: "Tauri updater rewrite", audience: 40 });
    const loose = item({ url: "https://a.example/2", title: "Tauri on Linux", audience: 40 });
    const big = item({ url: "https://a.example/3", title: "Tauri on Linux", audience: 95 });
    const [e, l, b] = scoreCandidates(fuse([exact, loose, big]), plan, NOW, 30);
    expect(e!.relevance).toBeGreaterThan(l!.relevance);
    expect(e!.score).toBeGreaterThan(l!.score);
    expect(b!.score).toBeGreaterThan(l!.score);
  });
});

describe("engagement keepers", () => {
  it("keep a reserved place for the most discussed on-topic threads, never for off-topic ones", () => {
    const plan = planTopic("Tauri", "q");
    const web = Array.from({ length: 6 }, (_, i) =>
      item({ source: "web", thread: false, url: `https://site${i}.example/tauri`, title: `Tauri Tauri guide ${i}`, text: "tauri", rank: i, quality: 0.75 }),
    );
    const discussed = item({ url: "https://www.reddit.com/r/rust/comments/k1/x/", title: "Thoughts after a year with tauri", audience: 20, rank: 20 });
    const viral = item({ url: "https://www.reddit.com/r/pics/comments/v1/x/", title: "Look at this", audience: 100, rank: 8 });
    const scored = markKeepers(scoreCandidates(fuse([...web, discussed, viral], identities), plan, NOW, 30), plan);
    expect(scored.find((c) => c.item === discussed)!.keeper).toBe(true);
    expect(scored.find((c) => c.item === viral)!.keeper).toBe(false);
    const top = selectRanked(scored, 4, 1).map((c) => c.item.url);
    expect(top).toContain(discussed.url);
    expect(top).not.toContain(viral.url);
    // Without a reserved slot the thread falls out of a list this short.
    expect(selectRanked(scored, 4, 0).map((c) => c.item.url)).not.toContain(discussed.url);
  });

  it("spend enrichment slots on on-entity items first, by audience; never on off-entity ones", () => {
    const on = item({ url: "https://r/1", title: "Tauri app", audience: 10 });
    const onBusy = item({ url: "https://r/2", title: "Tauri again", audience: 60 });
    const off = item({ url: "https://r/3", title: "Unrelated", audience: 99 });
    expect(enrichmentOrder([on, off, onBusy], ["Tauri"])).toEqual([onBusy, on]);
  });
});
