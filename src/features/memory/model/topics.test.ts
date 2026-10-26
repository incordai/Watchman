import { beforeEach, describe, expect, it, vi } from "vitest";

const sent: Array<{ path: string; init?: { method?: string; json?: unknown } }> = [];
let answer: unknown = {};
vi.mock("./memoryEngine", async (actual) => ({
  ...(await actual<typeof import("./memoryEngine")>()),
  engineJson: vi.fn(async (path: string, init?: { method?: string; json?: unknown }) => {
    sent.push({ path, init });
    return answer;
  }),
}));

import {
  fetchTopicMerges,
  fetchTopics,
  parseMerges,
  parseRegistryProjects,
  parseTopicView,
  parseTopics,
  renameTopic,
  topicsQuery,
  undoTopicMerge,
} from "./topics";

beforeEach(() => {
  sent.length = 0;
  answer = {};
});

describe("a project's topics", () => {
  it("lists one kind, dormant ones included unless hidden", () => {
    expect(topicsQuery("p1", { kind: "subject", find: "", dormant: true })).toBe("project=p1&kind=subject");
    expect(topicsQuery("p1", { kind: "session", find: "", dormant: false })).toBe("project=p1&kind=session&dormant=0");
  });

  it("ranks every topic by a text instead of listing one kind", () => {
    const query = new URLSearchParams(topicsQuery("p 1", { kind: "subject", find: "  worktree cleanup ", dormant: true }));
    expect(query.get("project")).toBe("p 1");
    expect(query.get("for")).toBe("worktree cleanup");
    expect(query.get("limit")).toBe("50");
    expect(query.has("kind")).toBe(false);
  });

  it("keeps the engine's order and reads its rows", async () => {
    answer = {
      topics: [
        { id: "t-b", label: "Second", items: 2, dormant: true, summary: "", score: 1.25 },
        { id: "t-a", label: "First", items: 1, session: true },
        { label: "no id" },
      ],
    };
    const rows = await fetchTopics("p1", { kind: "all", find: "", dormant: true });
    expect(sent[0]?.path).toBe("/v1/memory/topics?project=p1&kind=all");
    expect(rows.map((t) => t.id)).toEqual(["t-b", "t-a"]);
    expect(rows[0]).toMatchObject({ dormant: true, score: 1.25, session: false });
    expect(rows[1]).toMatchObject({ session: true, score: null, summary: "" });
  });

  it("opens a topic to its items by store, leaving out empty stores and marking gone ones", () => {
    const view = parseTopicView({
      topic: {
        stores: {
          code: { total: 2, items: [{ item_id: "c1", line: "src/a.ts:1 a", status: "active" }, { item_id: "c2", status: "stale" }] },
          beliefs: { total: 0, items: [] },
        },
      },
    });
    expect(view.stores).toEqual([
      {
        store: "code",
        total: 2,
        items: [
          { id: "c1", line: "src/a.ts:1 a", stale: false },
          { id: "c2", line: "", stale: true },
        ],
      },
    ]);
  });

  it("lists the merges the engine made, in its order, marking the undone ones", async () => {
    answer = {
      merges: [
        { seq: 2, from: "t-3", into: "t-4", from_label: "Three", into_label: "Four", score: 0.61, reason: "stray", at_ms: 20 },
        { seq: 1, from: "t-1", into: "t-2", score: 0.93, reason: "duplicate", at_ms: 10, undone_at_ms: 15 },
        { from: "t-5" },
      ],
      count: 2,
    };
    const merges = await fetchTopicMerges("p 1");
    expect(sent[0]?.path).toBe("/v1/memory/topics/merges?project=p%201");
    expect(merges).toEqual([
      { from: "t-3", into: "t-4", fromLabel: "Three", intoLabel: "Four", score: 0.61, reason: "stray", atMs: 20, undone: false },
      { from: "t-1", into: "t-2", fromLabel: "t-1", intoLabel: "t-2", score: 0.93, reason: "duplicate", atMs: 10, undone: true },
    ]);
    expect(parseMerges({ merges: "nope" })).toEqual([]);
  });

  it("chooses among live projects, most recently active first", () => {
    const projects = parseRegistryProjects({
      projects: [
        { id: "old", name: "Old", last_activity_ms: 1 },
        { id: "gone", name: "Gone", retired: true, last_activity_ms: 9 },
        { id: "new", name: "New", last_activity_ms: 5 },
      ],
    });
    expect(projects.map((p) => p.id)).toEqual(["new", "old"]);
  });

  it("renames with PATCH and undoes a merge by the topic merged away, in the project", async () => {
    await renameTopic("p1", "t/1", "Worktrees");
    expect(sent[0]).toEqual({ path: "/v1/memory/topics/t%2F1", init: { method: "PATCH", json: { project: "p1", label: "Worktrees" } } });
    await undoTopicMerge("p1", "t-1");
    expect(sent[1]).toEqual({ path: "/v1/memory/topics/merges/undo", init: { json: { project: "p1", from: "t-1" } } });
  });
});

describe("parseTopics", () => {
  it("reads nothing from a broken answer", () => {
    expect(parseTopics(null)).toEqual([]);
    expect(parseTopics({ topics: "nope" })).toEqual([]);
  });
});
