// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { buildGraphModel } from "./graphModel";
import type { MemoryGraph } from "./memoryEngine";
import { memoryStats } from "./memoryStats";

const edge = (from: string, to: string) => ({ from, to, kind: "Mentions", weight: 1 });

const graph: MemoryGraph = {
  nodes: [
    { id: "c1", kind: "Conversation", title: "fix login", space: "alpha", ts: 100 },
    { id: "c2", kind: "Conversation", title: "add tests", space: "alpha", ts: 200 },
    { id: "c3", kind: "Conversation", title: "deploy", space: "beta", ts: 300 },
    { id: "f1", kind: "File", title: "src/login.ts" },
    { id: "d1", kind: "Folder", title: "src" },
    { id: "db", kind: "File", title: "data/memory.redb" },
    { id: "t1", kind: "Tag", title: "auth" },
    { id: "lonely", kind: "Tag", title: "unused" },
  ],
  edges: [
    edge("c1", "f1"),
    edge("c2", "f1"),
    edge("c3", "t1"),
    edge("c1", "t1"),
    edge("d1", "f1"),
    edge("c1", "db"),
  ],
};

describe("buildGraphModel", () => {
  it("splits a node shared by two spaces into one node per space", () => {
    const model = buildGraphModel(graph);
    const tags = model.nodes.filter((n) => n.kind === "Tag").map((n) => n.proj);
    expect(tags.sort()).toEqual(["alpha", "beta"]);
  });

  it("lets a folder inherit the space of the file it contains", () => {
    const model = buildGraphModel(graph);
    const folder = model.nodes.find((n) => n.kind === "Folder");
    expect(folder?.proj).toBe("alpha");
    expect(model.edges).toContainEqual({ from: "d1@@alpha", to: "f1@@alpha" });
  });

  it("hides database files and nodes with no space", () => {
    const titles = buildGraphModel(graph).nodes.map((n) => n.title);
    expect(titles).not.toContain("data/memory.redb");
    expect(titles).not.toContain("unused");
  });
});

describe("memoryStats", () => {
  const stats = memoryStats(graph);

  it("reports the raw export size as the headline counts", () => {
    expect(stats.nodeCount).toBe(8);
    expect(stats.edgeCount).toBe(6);
  });

  it("ranks spaces by how many memories they hold", () => {
    expect(stats.spaces).toBe(2);
    expect(stats.topSpaces[0]).toEqual({ label: "alpha", value: 5 });
    expect(stats.topSpaces[1]).toEqual({ label: "beta", value: 2 });
  });

  it("counts every model node in exactly one degree bucket", () => {
    const total = stats.degreeBuckets.reduce((sum, b) => sum + b.value, 0);
    expect(total).toBe(7);
    expect(stats.degreeBuckets.find((b) => b.label === "0")?.value).toBe(0);
  });

  it("grows only from dated memories and ends at their total", () => {
    expect(stats.stampedCount).toBe(3);
    expect(stats.growth).toHaveLength(49);
    expect(stats.growth[0]).toEqual({ t: 100, v: 1 });
    expect(stats.growth[stats.growth.length - 1]).toEqual({ t: 300, v: 3 });
    expect(stats.newestTs).toBe(300);
  });

  // The panel's figures agree with its own bars (the owner, 2026-10-25: 960
  // orphans beside a "0 links" bar of 116). The node the page hides (no space)
  // is no orphan of the page's memories.
  it("counts orphans and undated memories among the memories the bars count", () => {
    expect(stats.connectedPct).toBe(100);
    expect(stats.orphans).toBe(stats.degreeBuckets.find((b) => b.label === "0")?.value);
    expect(stats.orphans).toBe(0);
    const shown = stats.degreeBuckets.reduce((sum, b) => sum + b.value, 0);
    expect(stats.undated).toBe(shown - stats.stampedCount);
    expect(stats.undated).toBe(4);
  });

  it("draws no curve and no ratios for an empty graph", () => {
    const empty = memoryStats({ nodes: [], edges: [] });
    expect(empty.growth).toEqual([]);
    expect(empty.connectedPct).toBe(0);
    expect(empty.density).toBe(0);
    expect(empty.kinds).toEqual([]);
  });
});
