// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { buildGraphModel } from "./graphModel";
import type { MemoryGraph } from "./memoryEngine";

export interface GrowthPoint {
  /** Epoch seconds. */
  t: number;
  /** Running total of dated memories at `t`. */
  v: number;
}

export interface CountRow {
  label: string;
  value: number;
}

export interface DegreeBucket extends CountRow {
  hint: string;
}

export interface MemoryStats {
  nodeCount: number;
  edgeCount: number;
  spaces: number;
  kinds: CountRow[];
  topSpaces: CountRow[];
  degreeBuckets: DegreeBucket[];
  growth: GrowthPoint[];
  stampedCount: number;
  connectedPct: number;
  orphans: number;
  /** Memories on the page with no date, from the same set as `stampedCount`. */
  undated: number;
  density: number;
  newestTs: number;
}

const GROWTH_STEPS = 48;
const TOP_ROWS = 6;

// Degree distributions have a long tail, so the buckets widen as they go.
const DEGREE_BUCKETS = [
  { label: "0", lo: 0, hi: 0 },
  { label: "1", lo: 1, hi: 1 },
  { label: "2", lo: 2, hi: 2 },
  { label: "3-4", lo: 3, hi: 4 },
  { label: "5-8", lo: 5, hi: 8 },
  { label: "9-16", lo: 9, hi: 16 },
  { label: "17+", lo: 17, hi: Infinity },
];

function topRows(counts: Map<string, number>): CountRow[] {
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_ROWS)
    .map(([label, value]) => ({ label, value }));
}

/**
 * Every figure on the Memory page, computed from the real graph. Headline
 * counts (`nodeCount`, `edgeCount`, `orphans`) use the raw export; the rest use
 * the per-space display model, exactly as the Incord dashboard does.
 */
export function memoryStats(graph: MemoryGraph): MemoryStats {
  const model = buildGraphModel(graph);
  const nodes = model.nodes;

  const byKind = new Map<string, number>();
  const bySpace = new Map<string, number>();
  for (const n of nodes) {
    byKind.set(n.kind, (byKind.get(n.kind) ?? 0) + 1);
    const space = n.proj.trim();
    if (space && space !== "(shared)") {
      bySpace.set(space, (bySpace.get(space) ?? 0) + 1);
    }
  }

  // Undated nodes are left off the curve rather than drawn at the epoch.
  const stamped = nodes
    .map((n) => n.ts ?? 0)
    .filter((t) => t > 0)
    .sort((a, b) => a - b);
  const growth: GrowthPoint[] = [];
  if (stamped.length > 1) {
    const t0 = stamped[0];
    const t1 = stamped[stamped.length - 1];
    for (let i = 0; i <= GROWTH_STEPS; i++) {
      const t = t0 + ((t1 - t0) * i) / GROWTH_STEPS;
      let lo = 0;
      let hi = stamped.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (stamped[mid] <= t) lo = mid + 1;
        else hi = mid;
      }
      growth.push({ t, v: lo });
    }
  }

  // Count only nodes we have that appear in some edge, so "linked" can never
  // exceed the node count.
  const degree = new Map<string, number>();
  for (const e of model.edges) {
    degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
    degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
  }
  const linkedCount = nodes.filter((n) => (degree.get(n.id) ?? 0) > 0).length;
  const connectedPct = nodes.length ? (linkedCount / nodes.length) * 100 : 0;
  const density = nodes.length ? model.edges.length / nodes.length : 0;

  const degreeBuckets = DEGREE_BUCKETS.map((b) => {
    const value = nodes.filter((n) => {
      const d = degree.get(n.id) ?? 0;
      return d >= b.lo && d <= b.hi;
    }).length;
    const what =
      b.lo === b.hi
        ? `${b.lo} link${b.lo === 1 ? "" : "s"}`
        : `${b.label} links`;
    return {
      label: b.label,
      value,
      hint: `${value.toLocaleString()} memories carry ${what}`,
    };
  });

  return {
    nodeCount: graph.nodes.length,
    edgeCount: graph.edges.length,
    spaces: bySpace.size,
    kinds: topRows(byKind),
    topSpaces: topRows(bySpace),
    degreeBuckets,
    growth,
    stampedCount: stamped.length,
    connectedPct,
    // The same memories the bars count (`model.nodes`), never the raw export
    // minus them: that mixed two sets and showed 960 orphans beside a "0 links"
    // bar of 116 (the owner, 2026-10-25). The raw export also holds what the page
    // hides (database files, nodes with no space).
    orphans: nodes.length - linkedCount,
    undated: nodes.length - stamped.length,
    density,
    newestTs: stamped.length ? stamped[stamped.length - 1] : 0,
  };
}
