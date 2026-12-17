// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { GraphModel } from "./graphModel";
import {
  analyzeGraphHealth,
  buildStandaloneGraphHtml,
  computeAtlas3DLayout,
  computeLayeredLayout,
  computeReach,
  computeStarMapLayout,
  filterGraphModel,
  findShortestPath,
  searchGraphNodes,
} from "./graphAnalytics";

const SAMPLE_GRAPH: GraphModel = {
  nodes: [
    { id: "f1", kind: "Folder", title: "src/api", proj: "demo", deg: 2, ts: 1000 },
    { id: "a", kind: "File", title: "src/api/router.ts", proj: "demo", deg: 3, ts: 2000 },
    { id: "b", kind: "File", title: "src/api/auth.ts", proj: "demo", deg: 3, ts: 2000 },
    { id: "c", kind: "Conversation", title: "Fix OAuth retry loop", proj: "demo", deg: 2, ts: 199_900 },
    { id: "t", kind: "Tag", title: "oauth", proj: "demo", deg: 1, ts: 199_900 },
  ],
  edges: [
    { from: "f1", to: "a" },
    { from: "a", to: "b" },
    { from: "b", to: "a" }, // cycle a <-> b
    { from: "c", to: "b" },
    { from: "c", to: "t" },
  ],
};

describe("graphAnalytics", () => {
  it("computes directed upstream, downstream, and bidirectional reach", () => {
    const down = computeReach(SAMPLE_GRAPH, "f1", "downstream");
    expect([...down.hops.keys()].sort()).toEqual(["a", "b", "f1"]);
    expect(down.hops.get("b")).toBe(2);

    const up = computeReach(SAMPLE_GRAPH, "t", "upstream");
    expect([...up.hops.keys()].sort()).toEqual(["c", "t"]);

    const both = computeReach(SAMPLE_GRAPH, "c", "both");
    expect(both.hops.has("f1")).toBe(true);
    expect(both.hops.has("t")).toBe(true);
  });

  it("finds shortest directed path first and falls back to undirected when needed", () => {
    const dir = findShortestPath(SAMPLE_GRAPH, "f1", "b");
    expect(dir?.directed).toBe(true);
    expect(dir?.nodeIds).toEqual(["f1", "a", "b"]);

    const undir = findShortestPath(SAMPLE_GRAPH, "f1", "t");
    expect(undir?.directed).toBe(false);
    expect(undir?.nodeIds).toEqual(["f1", "a", "b", "c", "t"]);
  });

  it("detects dependency cycles, coupling fan-in/out, and hotspots", () => {
    const issues = new Map([["b", 2]]);
    const health = analyzeGraphHealth(SAMPLE_GRAPH, issues);
    expect(health.cycles.length).toBe(1);
    expect([...health.cycles[0]].sort()).toEqual(["a", "b"]);
    expect(health.metricsById.get("b")?.inCycle).toBe(true);
    expect(health.metricsById.get("b")?.fanIn).toBe(2);
    expect(health.hotspots[0]?.id).toBe("b");
  });

  it("filters by semantic lens and recency window", () => {
    const lens = filterGraphModel(SAMPLE_GRAPH, ["File"], "all");
    expect(lens.nodes.map((n) => n.id).sort()).toEqual(["a", "b"]);
    expect(lens.edges.length).toBe(2);

    const recent = filterGraphModel(SAMPLE_GRAPH, [], "24h", 200_000);
    // Conversations/Tags at ts=199900 plus their direct neighbor b remain.
    expect(recent.nodes.map((n) => n.id).sort()).toEqual(["b", "c", "t"]);
  });

  it("ranks fuzzy node searches cleanly", () => {
    const hits = searchGraphNodes(SAMPLE_GRAPH.nodes, "oauth");
    expect(hits[0]?.id).toBe("t");
    expect(hits.some((h) => h.id === "c")).toBe(true);
  });

  it("produces finite deterministic positions for Star Map, Layered, and 3D Atlas layouts", () => {
    const star = computeStarMapLayout(SAMPLE_GRAPH, 1000, 700);
    expect(star.positions.size).toBe(SAMPLE_GRAPH.nodes.length);
    expect(star.sectors.length).toBeGreaterThan(0);

    const layered = computeLayeredLayout(SAMPLE_GRAPH, 1000, 700);
    expect(layered.positions.size).toBe(SAMPLE_GRAPH.nodes.length);
    expect(layered.layers).toBeGreaterThan(0);

    const atlas3d = computeAtlas3DLayout(SAMPLE_GRAPH);
    expect(atlas3d.positions.size).toBe(SAMPLE_GRAPH.nodes.length);
    expect(atlas3d.trunkId).toBeTruthy();
  });

  it("builds a self-contained interactive HTML export", () => {
    const health = analyzeGraphHealth(SAMPLE_GRAPH);
    const html = buildStandaloneGraphHtml({
      title: "Demo Atlas",
      space: "demo",
      model: SAMPLE_GRAPH,
      colorsByKind: { File: "#60a5fa", Conversation: "#d97757" },
      health,
    });
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("Demo Atlas");
    expect(html).toContain("Fix OAuth retry loop");
  });
});
