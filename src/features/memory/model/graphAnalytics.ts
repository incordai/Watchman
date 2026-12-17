// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Archify-style Memory Graph analytics, deterministic layouts, and standalone export
 *
 * Pure analytics and layout functions for Watchman's Memory Graph (`GraphPage.tsx`,
 * `graphScene.ts`, `Graph3DScene.tsx`):
 *   - Multi-hop upstream / downstream / bidirectional reach traversal
 *   - Directed-first shortest route tracing (`A -> B`)
 *   - Semantic kind lens & recency time filtering
 *   - Tarjan cycle detection, fan-in / fan-out coupling, and hotspot scoring
 *   - Deterministic Radial Star Map, Layered Hierarchy, and 3D Trunk-Layer layouts
 *   - Self-contained interactive HTML export (dark/light, node search, reach highlight)
 */

import type { GraphModel, ModelEdge, ModelNode } from "./graphModel";

export type GraphLayoutMode = "star" | "layered" | "atlas3d" | "force";
export type ReachDirection = "both" | "upstream" | "downstream";
export type RecencyWindow = "all" | "24h" | "7d" | "30d";

export interface ReachResult {
  originId: string;
  direction: ReachDirection;
  /** Map of reachable node id -> hop distance from origin (origin = 0). */
  hops: Map<string, number>;
  /** Edge keys (`from->to`) belonging to the reach subgraph. */
  edgeKeys: Set<string>;
}

export interface RouteResult {
  sourceId: string;
  targetId: string;
  nodeIds: string[];
  edgeKeys: Set<string>;
  directed: boolean;
}

export interface NodeMetrics {
  fanIn: number;
  fanOut: number;
  totalDegree: number;
  inCycle: boolean;
  hotspotScore: number;
}

export interface GraphHealthSummary {
  /** Strongly connected components with >= 2 nodes (dependency / link cycles). */
  cycles: string[][];
  /** Top high-coupling / high-activity hotspot node ids (sorted descending). */
  hotspots: { id: string; title: string; kind: string; score: number; fanIn: number; fanOut: number }[];
  metricsById: Map<string, NodeMetrics>;
  avgDegree: number;
  density: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface Point3D {
  x: number;
  y: number;
  z: number;
  layer: number;
}

export interface StarSector {
  label: string;
  kind: string;
  startAngle: number;
  endAngle: number;
  midAngle: number;
  count: number;
}

export interface StarMapLayout {
  positions: Map<string, Point2D>;
  sectors: StarSector[];
  outerRadius: number;
  innerRadius: number;
}

export interface LayeredLayout {
  positions: Map<string, Point2D>;
  layers: number;
  width: number;
  height: number;
}

export interface Atlas3DLayout {
  positions: Map<string, Point3D>;
  trunkId: string | null;
  maxLayer: number;
}

export const edgeKey = (from: string, to: string): string => `${from}->${to}`;

function buildAdjacency(model: GraphModel) {
  const out = new Map<string, string[]>();
  const inc = new Map<string, string[]>();
  for (const n of model.nodes) {
    out.set(n.id, []);
    inc.set(n.id, []);
  }
  for (const e of model.edges) {
    if (!out.has(e.from) || !out.has(e.to)) continue;
    out.get(e.from)!.push(e.to);
    inc.get(e.to)!.push(e.from);
  }
  return { out, inc };
}

/**
 * Multi-hop BFS reach from `originId`.
 * `downstream` follows outgoing edges (`from -> to`), `upstream` follows incoming (`to -> from`),
 * and `both` follows both directions.
 */
export function computeReach(
  model: GraphModel,
  originId: string,
  direction: ReachDirection = "both",
  maxHops = 6,
): ReachResult {
  const hops = new Map<string, number>();
  const edgeKeys = new Set<string>();
  const nodeIds = new Set(model.nodes.map((n) => n.id));
  if (!nodeIds.has(originId)) {
    return { originId, direction, hops, edgeKeys };
  }

  const { out, inc } = buildAdjacency(model);
  hops.set(originId, 0);
  const queue: string[] = [originId];

  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    const dist = hops.get(cur) ?? 0;
    if (dist >= maxHops) continue;

    if (direction === "downstream" || direction === "both") {
      for (const next of out.get(cur) ?? []) {
        edgeKeys.add(edgeKey(cur, next));
        if (!hops.has(next)) {
          hops.set(next, dist + 1);
          queue.push(next);
        }
      }
    }
    if (direction === "upstream" || direction === "both") {
      for (const prev of inc.get(cur) ?? []) {
        edgeKeys.add(edgeKey(prev, cur));
        if (!hops.has(prev)) {
          hops.set(prev, dist + 1);
          queue.push(prev);
        }
      }
    }
  }

  return { originId, direction, hops, edgeKeys };
}

/**
 * Shortest path between `sourceId` and `targetId`.
 * Tries a directed path first; if unreachable along edge direction, falls back to undirected
 * so users can always inspect how two items in a space relate.
 */
export function findShortestPath(
  model: GraphModel,
  sourceId: string,
  targetId: string,
): RouteResult | null {
  if (sourceId === targetId) {
    return { sourceId, targetId, nodeIds: [sourceId], edgeKeys: new Set(), directed: true };
  }
  const { out, inc } = buildAdjacency(model);
  if (!out.has(sourceId) || !out.has(targetId)) return null;

  const bfs = (directed: boolean): string[] | null => {
    const parent = new Map<string, string | null>([[sourceId, null]]);
    const queue = [sourceId];
    for (let head = 0; head < queue.length; head++) {
      const cur = queue[head];
      const nexts = directed
        ? (out.get(cur) ?? [])
        : [...(out.get(cur) ?? []), ...(inc.get(cur) ?? [])];
      for (const nxt of nexts) {
        if (parent.has(nxt)) continue;
        parent.set(nxt, cur);
        if (nxt === targetId) {
          const path: string[] = [];
          let p: string | null = targetId;
          while (p !== null) {
            path.push(p);
            p = parent.get(p) ?? null;
          }
          path.reverse();
          return path;
        }
        queue.push(nxt);
      }
    }
    return null;
  };

  let directed = true;
  let path = bfs(true);
  if (!path) {
    directed = false;
    path = bfs(false);
  }
  if (!path) return null;

  const edgeSet = new Set(model.edges.map((e) => edgeKey(e.from, e.to)));
  const edgeKeys = new Set<string>();
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i];
    const b = path[i + 1];
    if (edgeSet.has(edgeKey(a, b))) edgeKeys.add(edgeKey(a, b));
    if (edgeSet.has(edgeKey(b, a))) edgeKeys.add(edgeKey(b, a));
  }

  return { sourceId, targetId, nodeIds: path, edgeKeys, directed };
}

/**
 * Apply semantic kind lens (`lensKinds`: empty = all kinds) and optional recency window.
 * Keeps structural Folder ancestors of matching nodes so hierarchy edges stay intact.
 */
export function filterGraphModel(
  model: GraphModel,
  lensKinds: readonly string[],
  recency: RecencyWindow,
  nowSec = Math.floor(Date.now() / 1000),
): GraphModel {
  const kindSet = lensKinds.length > 0 ? new Set(lensKinds) : null;
  const cutoffSec =
    recency === "24h"
      ? nowSec - 86_400
      : recency === "7d"
        ? nowSec - 7 * 86_400
        : recency === "30d"
          ? nowSec - 30 * 86_400
          : 0;

  const kept = new Set<string>();
  for (const n of model.nodes) {
    const kindOk = !kindSet || kindSet.has(n.kind);
    const timeOk = cutoffSec === 0 || !n.ts || n.ts >= cutoffSec;
    if (kindOk && timeOk) kept.add(n.id);
  }

  // If a recency filter is active (without a strict kind filter excluding Folders), pull in
  // direct neighbors of recent Conversations/Files so their context stays visible.
  if (cutoffSec > 0 && !kindSet) {
    const direct = new Set(kept);
    for (const e of model.edges) {
      if (direct.has(e.from)) kept.add(e.to);
      if (direct.has(e.to)) kept.add(e.from);
    }
  }

  const nodes = model.nodes.filter((n) => kept.has(n.id));
  const edges = model.edges.filter((e) => kept.has(e.from) && kept.has(e.to));
  return { nodes, edges };
}

/** Instant ranked fuzzy node search across title, kind, and space. */
export function searchGraphNodes(
  nodes: readonly ModelNode[],
  query: string,
  limit = 14,
): ModelNode[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return [...nodes].sort((a, b) => b.deg - a.deg).slice(0, limit);
  }
  const scored: { node: ModelNode; score: number }[] = [];
  for (const node of nodes) {
    const title = node.title.toLowerCase();
    const kind = node.kind.toLowerCase();
    let score = 0;
    if (title === q) score = 1000;
    else if (title.startsWith(q)) score = 750;
    else if (title.includes(q)) score = 500 - title.indexOf(q);
    else if (kind.includes(q)) score = 200;
    else {
      // Subsequence match
      let qi = 0;
      for (let i = 0; i < title.length && qi < q.length; i++) {
        if (title[i] === q[qi]) qi++;
      }
      if (qi === q.length) score = 120;
    }
    if (score > 0) {
      scored.push({ node, score: score + Math.min(80, node.deg * 3) });
    }
  }
  scored.sort((a, b) => b.score - a.score || b.node.deg - a.node.deg);
  return scored.slice(0, limit).map((s) => s.node);
}

/**
 * Archify-style graph health diagnostics:
 * - Tarjan strongly connected components (cycles of size >= 2)
 * - Fan-in / fan-out coupling metrics
 * - Top hotspot nodes ranked by connectivity & issue count
 */
export function analyzeGraphHealth(
  model: GraphModel,
  issueCounts?: ReadonlyMap<string, number>,
): GraphHealthSummary {
  const { out, inc } = buildAdjacency(model);

  // Tarjan's SCC algorithm
  let idx = 0;
  const indexMap = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  const strongConnect = (v: string) => {
    indexMap.set(v, idx);
    lowlink.set(v, idx);
    idx++;
    stack.push(v);
    onStack.add(v);

    for (const w of out.get(v) ?? []) {
      if (!indexMap.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indexMap.get(w)!));
      }
    }

    if (lowlink.get(v) === indexMap.get(v)) {
      const comp: string[] = [];
      for (;;) {
        const w = stack.pop()!;
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      if (comp.length >= 2) {
        cycles.push(comp);
      }
    }
  };

  for (const n of model.nodes) {
    if (!indexMap.has(n.id)) strongConnect(n.id);
  }

  const cycleNodes = new Set(cycles.flat());
  const metricsById = new Map<string, NodeMetrics>();
  let totalDegSum = 0;

  const hotspots: GraphHealthSummary["hotspots"] = [];
  for (const n of model.nodes) {
    const fanIn = inc.get(n.id)?.length ?? 0;
    const fanOut = out.get(n.id)?.length ?? 0;
    const totalDegree = fanIn + fanOut;
    totalDegSum += totalDegree;
    const inCycle = cycleNodes.has(n.id);
    const issues = issueCounts?.get(n.id) ?? 0;
    const hotspotScore = totalDegree * 2 + (inCycle ? 8 : 0) + issues * 10;
    metricsById.set(n.id, { fanIn, fanOut, totalDegree, inCycle, hotspotScore });
    if (totalDegree > 0 || issues > 0 || inCycle) {
      hotspots.push({
        id: n.id,
        title: n.title,
        kind: n.kind,
        score: hotspotScore,
        fanIn,
        fanOut,
      });
    }
  }

  hotspots.sort((a, b) => b.score - a.score);
  const n = model.nodes.length;
  const avgDegree = n > 0 ? totalDegSum / n : 0;
  const density = n > 1 ? model.edges.length / (n * (n - 1)) : 0;

  return {
    cycles,
    hotspots: hotspots.slice(0, 12),
    metricsById,
    avgDegree,
    density,
  };
}

const KIND_ORDER = ["Folder", "File", "Conversation", "Tag"];

function sectorKey(node: ModelNode): { key: string; label: string; kind: string } {
  if (node.kind === "File" || node.kind === "Folder") {
    const parts = node.title.replace(/\\/g, "/").split("/").filter(Boolean);
    if (parts.length >= 2) {
      const top = parts[0];
      return { key: `dir:${top}`, label: top, kind: node.kind };
    }
  }
  const label = node.kind === "Tag" ? "Topics" : `${node.kind}s`;
  return { key: `kind:${node.kind}`, label, kind: node.kind };
}

/**
 * Archify-inspired **Radial Star Map** layout:
 * Groups nodes by top-level module / kind into clean angular sectors around an outer ring,
 * placing top hub anchors slightly inside so curved dependency chords read cleanly without hairballs.
 */
export function computeStarMapLayout(
  model: GraphModel,
  width: number,
  height: number,
): StarMapLayout {
  const positions = new Map<string, Point2D>();
  const sectors: StarSector[] = [];
  const cx = width / 2;
  const cy = height / 2;
  const minDim = Math.max(320, Math.min(width, height));
  const outerRadius = minDim * 0.39;
  const innerRadius = minDim * 0.21;

  if (model.nodes.length === 0) {
    return { positions, sectors, outerRadius, innerRadius };
  }

  // Group into sectors; merge tiny 1-node directory sectors into their kind bucket so ring stays clean.
  const rawGroups = new Map<string, { label: string; kind: string; nodes: ModelNode[] }>();
  for (const node of model.nodes) {
    const s = sectorKey(node);
    const existing = rawGroups.get(s.key);
    if (existing) existing.nodes.push(node);
    else rawGroups.set(s.key, { label: s.label, kind: s.kind, nodes: [node] });
  }

  const groups = new Map<string, { label: string; kind: string; nodes: ModelNode[] }>();
  for (const [k, g] of rawGroups) {
    if (k.startsWith("dir:") && g.nodes.length < 3 && rawGroups.size > 7) {
      const fallbackKey = `kind:${g.kind}`;
      const existing = groups.get(fallbackKey);
      if (existing) existing.nodes.push(...g.nodes);
      else groups.set(fallbackKey, { label: `${g.kind}s`, kind: g.kind, nodes: [...g.nodes] });
    } else {
      groups.set(k, g);
    }
  }

  const ordered = [...groups.values()].sort((a, b) => {
    const ka = KIND_ORDER.indexOf(a.kind);
    const kb = KIND_ORDER.indexOf(b.kind);
    if (ka !== kb) return (ka < 0 ? 99 : ka) - (kb < 0 ? 99 : kb);
    return b.nodes.length - a.nodes.length;
  });

  const gapAngle = ordered.length > 1 ? Math.min(0.11, (Math.PI * 0.32) / ordered.length) : 0;
  const usableAngle = Math.PI * 2 - gapAngle * ordered.length;
  const totalCount = model.nodes.length;
  let cursor = -Math.PI / 2;

  for (const group of ordered) {
    const span = Math.max(0.18, (group.nodes.length / totalCount) * usableAngle);
    const startAngle = cursor;
    const endAngle = cursor + span;
    const midAngle = (startAngle + endAngle) / 2;
    sectors.push({
      label: group.label,
      kind: group.kind,
      startAngle,
      endAngle,
      midAngle,
      count: group.nodes.length,
    });

    // Sort highest-degree nodes toward the center of the sector for symmetrical chords.
    const sorted = [...group.nodes].sort((a, b) => b.deg - a.deg || a.title.localeCompare(b.title));
    const n = sorted.length;
    for (let i = 0; i < n; i++) {
      const node = sorted[i];
      const frac = n === 1 ? 0.5 : i / (n - 1);
      const angle = startAngle + frac * span;
      // Put high-degree hub nodes on a slightly recessed inner tier if the sector is dense.
      const tier =
        n > 14 && i < Math.ceil(n * 0.22)
          ? innerRadius + (outerRadius - innerRadius) * 0.45
          : n > 24 && i % 2 === 1
            ? outerRadius * 0.88
            : outerRadius;
      positions.set(node.id, {
        x: cx + Math.cos(angle) * tier,
        y: cy + Math.sin(angle) * tier,
      });
    }
    cursor = endAngle + gapAngle;
  }

  return { positions, sectors, outerRadius, innerRadius };
}

/**
 * Deterministic **Layered Hierarchy** layout:
 * Ranks nodes top-to-bottom by semantic role & BFS depth (Folders -> Files -> Conversations -> Topics),
 * with zero hairball overlap.
 */
export function computeLayeredLayout(
  model: GraphModel,
  width: number,
  height: number,
): LayeredLayout {
  const positions = new Map<string, Point2D>();
  if (model.nodes.length === 0) {
    return { positions, layers: 0, width, height };
  }

  const { out, inc } = buildAdjacency(model);
  const rank = new Map<string, number>();

  // Seed roots (in-degree 0 or Folder/Tag) at layer 0, then BFS downward.
  const queue: string[] = [];
  for (const n of model.nodes) {
    if ((inc.get(n.id)?.length ?? 0) === 0 || n.kind === "Folder") {
      rank.set(n.id, n.kind === "Folder" ? 0 : 1);
      queue.push(n.id);
    }
  }
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    const r = rank.get(cur) ?? 0;
    for (const nxt of out.get(cur) ?? []) {
      const candidate = Math.min(5, r + 1);
      if (!rank.has(nxt) || (rank.get(nxt)! < candidate && candidate <= 4)) {
        rank.set(nxt, candidate);
        queue.push(nxt);
      }
    }
  }
  for (const n of model.nodes) {
    if (!rank.has(n.id)) {
      rank.set(n.id, n.kind === "Tag" ? 0 : n.kind === "Conversation" ? 2 : 1);
    }
  }

  const buckets = new Map<number, ModelNode[]>();
  for (const n of model.nodes) {
    const r = rank.get(n.id) ?? 0;
    const list = buckets.get(r);
    if (list) list.push(n);
    else buckets.set(r, [n]);
  }

  const orderedRanks = [...buckets.keys()].sort((a, b) => a - b);
  const layerGap = Math.max(120, Math.min(180, (height - 120) / Math.max(1, orderedRanks.length)));
  const totalHeight = Math.max(height, orderedRanks.length * layerGap + 120);
  const startY = (height - (orderedRanks.length - 1) * layerGap) / 2;

  let maxRowWidth = width;
  orderedRanks.forEach((r, rowIdx) => {
    const row = buckets.get(r)!.sort((a, b) => b.deg - a.deg || a.title.localeCompare(b.title));
    // Wrap very wide rows onto a slight staggered sub-row so labels stay readable.
    const spacing = Math.max(76, Math.min(148, (width - 140) / Math.max(1, row.length)));
    const rowW = (row.length - 1) * spacing;
    maxRowWidth = Math.max(maxRowWidth, rowW + 160);
    const startX = width / 2 - rowW / 2;
    const baseY = startY + rowIdx * layerGap;
    row.forEach((node, colIdx) => {
      const stagger = row.length > 12 ? (colIdx % 2 === 0 ? -18 : 18) : 0;
      positions.set(node.id, {
        x: startX + colIdx * spacing,
        y: baseY + stagger,
      });
    });
  });

  return { positions, layers: orderedRanks.length, width: maxRowWidth, height: totalHeight };
}

/**
 * Archify-inspired **3D Layer-Trunk Atlas** coordinates:
 * Places the highest-degree hub at the vertical trunk (`x=0, z=0`) and arranges connected
 * nodes on concentric orbital rings stratified vertically by hop distance.
 */
export function computeAtlas3DLayout(model: GraphModel): Atlas3DLayout {
  const positions = new Map<string, Point3D>();
  if (model.nodes.length === 0) {
    return { positions, trunkId: null, maxLayer: 0 };
  }

  const sorted = [...model.nodes].sort((a, b) => b.deg - a.deg);
  const trunk = sorted[0];
  const reach = computeReach(model, trunk.id, "both", 6);

  const byLayer = new Map<number, ModelNode[]>();
  let maxLayer = 0;
  for (const n of model.nodes) {
    const layer = n.id === trunk.id ? 0 : (reach.hops.get(n.id) ?? 4);
    maxLayer = Math.max(maxLayer, layer);
    const list = byLayer.get(layer);
    if (list) list.push(n);
    else byLayer.set(layer, [n]);
  }

  positions.set(trunk.id, { x: 0, y: 0, z: 0, layer: 0 });

  for (const [layer, list] of byLayer.entries()) {
    if (layer === 0) continue;
    list.sort((a, b) => a.kind.localeCompare(b.kind) || b.deg - a.deg);
    const radius = 16 + layer * 14 + Math.min(18, list.length * 0.45);
    const y = (layer - maxLayer / 2) * 14;
    for (let i = 0; i < list.length; i++) {
      const angle = (i / list.length) * Math.PI * 2 + layer * 0.4;
      const jitterY = list.length > 18 ? ((i % 3) - 1) * 2.8 : 0;
      positions.set(list[i].id, {
        x: Math.cos(angle) * radius,
        y: y + jitterY,
        z: Math.sin(angle) * radius,
        layer,
      });
    }
  }

  return { positions, trunkId: trunk.id, maxLayer };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Generate a portable, zero-dependency, self-contained interactive HTML snapshot of the active
 * Memory Graph (Archify style: Star Map SVG, node search, dark/light toggle, click-to-trace reach).
 */
export function buildStandaloneGraphHtml(options: {
  title: string;
  space: string;
  model: GraphModel;
  colorsByKind: Record<string, string>;
  health: GraphHealthSummary;
}): string {
  const { title, space, model, colorsByKind, health } = options;
  const W = 1200;
  const H = 820;
  const layout = computeStarMapLayout(model, W, H);
  const payload = {
    title,
    space,
    nodes: model.nodes.map((n) => {
      const pos = layout.positions.get(n.id) ?? { x: W / 2, y: H / 2 };
      const m = health.metricsById.get(n.id);
      return {
        id: n.id,
        title: n.title,
        kind: n.kind,
        color: colorsByKind[n.kind] ?? "#8a8a8a",
        deg: n.deg,
        fanIn: m?.fanIn ?? 0,
        fanOut: m?.fanOut ?? 0,
        inCycle: m?.inCycle ?? false,
        x: Math.round(pos.x * 10) / 10,
        y: Math.round(pos.y * 10) / 10,
      };
    }),
    edges: model.edges.map((e: ModelEdge) => ({ from: e.from, to: e.to })),
    sectors: layout.sectors.map((s) => ({
      label: s.label,
      midAngle: Math.round(s.midAngle * 1000) / 1000,
      count: s.count,
    })),
    cycles: health.cycles.length,
    outerRadius: Math.round(layout.outerRadius),
  };
  const safeJson = JSON.stringify(payload).replace(/<\/script/gi, "<\\/script");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(title)} — Watchman Atlas</title>
<style>
  :root { --bg:#16171a; --panel:#1f2126; --edge:rgba(255,255,255,.11); --ink:#eceef2; --muted:#9aa0ad; --accent:#d97757; }
  html.light { --bg:#f5f6f8; --panel:#ffffff; --edge:rgba(0,0,0,.1); --ink:#1d1f24; --muted:#606675; --accent:#c86443; }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:13px/1.45 system-ui,-apple-system,sans-serif; height:100vh; display:flex; flex-direction:column; overflow:hidden; }
  header { display:flex; align-items:center; gap:10px; padding:10px 16px; border-bottom:1px solid var(--edge); background:var(--panel); }
  header h1 { margin:0; font-size:14px; font-weight:600; }
  header .meta { color:var(--muted); font-size:12px; }
  header input { margin-left:auto; width:220px; padding:5px 10px; border-radius:7px; border:1px solid var(--edge); background:var(--bg); color:var(--ink); font:inherit; }
  header button { padding:5px 10px; border-radius:7px; border:1px solid var(--edge); background:transparent; color:var(--ink); cursor:pointer; font:inherit; }
  header button:hover { border-color:var(--accent); }
  main { flex:1; display:flex; min-height:0; position:relative; }
  svg { flex:1; width:100%; height:100%; display:block; }
  aside { width:290px; border-left:1px solid var(--edge); background:var(--panel); padding:14px; overflow:auto; display:none; }
  aside.open { display:block; }
  .pill { display:inline-block; padding:2px 8px; border-radius:99px; font-size:10px; font-weight:700; text-transform:uppercase; color:#111; margin-bottom:8px; }
  .item { display:block; width:100%; text-align:left; padding:5px 7px; border:0; background:transparent; color:var(--ink); border-radius:6px; cursor:pointer; font:inherit; }
  .item:hover { background:rgba(128,128,128,.15); }
  .dim { opacity:.14; }
  .edge { fill:none; stroke:rgba(160,165,180,.22); stroke-width:1.1; transition:opacity .15s; }
  .edge.lit { stroke:var(--accent); stroke-width:2; opacity:.9; }
</style>
</head>
<body>
<header>
  <h1>${escapeHtml(title)}</h1>
  <span class="meta">${escapeHtml(space)} · ${model.nodes.length} nodes · ${model.edges.length} links${health.cycles.length ? ` · ${health.cycles.length} cycles` : ""}</span>
  <input id="q" type="search" placeholder="Search nodes (/)" />
  <button id="theme" type="button">Light / Dark</button>
</header>
<main>
  <svg id="svg" viewBox="0 0 ${W} ${H}"></svg>
  <aside id="aside"></aside>
</main>
<script>
const DATA = ${safeJson};
const svg = document.getElementById("svg");
const aside = document.getElementById("aside");
const byId = new Map(DATA.nodes.map(n => [n.id, n]));
const cx = ${W / 2}, cy = ${H / 2};
let selected = null;

function el(tag, attrs = {}) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function render(query = "") {
  svg.innerHTML = "";
  const q = query.trim().toLowerCase();
  const ring = el("circle", { cx, cy, r: DATA.outerRadius, fill: "none", stroke: "rgba(150,155,170,.16)", "stroke-dasharray": "4 6" });
  svg.appendChild(ring);
  for (const s of DATA.sectors) {
    const r = DATA.outerRadius + 34;
    const t = el("text", { x: cx + Math.cos(s.midAngle) * r, y: cy + Math.sin(s.midAngle) * r, "text-anchor": "middle", fill: "var(--muted)", "font-size": "11", "font-weight": "600" });
    t.textContent = s.label + " (" + s.count + ")";
    svg.appendChild(t);
  }
  const litNodes = new Set();
  if (selected) {
    litNodes.add(selected);
    for (const e of DATA.edges) {
      if (e.from === selected) litNodes.add(e.to);
      if (e.to === selected) litNodes.add(e.from);
    }
  } else if (q) {
    for (const n of DATA.nodes) if (n.title.toLowerCase().includes(q)) litNodes.add(n.id);
  }
  const filtering = selected !== null || q.length > 0;
  for (const e of DATA.edges) {
    const a = byId.get(e.from), b = byId.get(e.to);
    if (!a || !b) continue;
    const isLit = selected ? (e.from === selected || e.to === selected) : (q && litNodes.has(e.from) && litNodes.has(e.to));
    const mx = (a.x + b.x) * 0.5 * 0.4 + cx * 0.6;
    const my = (a.y + b.y) * 0.5 * 0.4 + cy * 0.6;
    const p = el("path", { d: "M" + a.x + "," + a.y + " Q" + mx.toFixed(1) + "," + my.toFixed(1) + " " + b.x + "," + b.y, class: "edge" + (isLit ? " lit" : filtering ? " dim" : "") });
    svg.appendChild(p);
  }
  for (const n of DATA.nodes) {
    const r = 4.5 + Math.sqrt(n.deg) * 1.4;
    const g = el("g", { class: filtering && !litNodes.has(n.id) ? "dim" : "", style: "cursor:pointer" });
    g.appendChild(el("circle", { cx: n.x, cy: n.y, r, fill: n.color, stroke: n.inCycle ? "#f59e0b" : "rgba(255,255,255,.45)", "stroke-width": n.inCycle ? 2 : 1 }));
    if (!filtering || litNodes.has(n.id)) {
      const showLabel = n.id === selected || (q && litNodes.has(n.id)) || n.deg >= 5;
      if (showLabel) {
        const lbl = el("text", { x: n.x + r + 5, y: n.y + 4, fill: "var(--ink)", "font-size": "11" });
        lbl.textContent = n.title.slice(0, 30);
        g.appendChild(lbl);
      }
    }
    g.addEventListener("click", () => select(n.id));
    svg.appendChild(g);
  }
}

function select(id) {
  selected = selected === id ? null : id;
  render(document.getElementById("q").value);
  if (!selected) { aside.classList.remove("open"); return; }
  const n = byId.get(selected);
  const neighbors = DATA.edges.filter(e => e.from === selected || e.to === selected).map(e => byId.get(e.from === selected ? e.to : e.from)).filter(Boolean);
  aside.classList.add("open");
  aside.innerHTML = '<span class="pill" style="background:' + n.color + '">' + n.kind + '</span>'
    + '<div style="font-weight:600;margin-bottom:4px;word-break:break-word"></div>'
    + '<div style="color:var(--muted);font-size:12px;margin-bottom:12px">in ' + n.fanIn + ' · out ' + n.fanOut + (n.inCycle ? ' · cycle' : '') + '</div>'
    + '<div style="font-size:11px;font-weight:700;color:var(--muted);margin-bottom:6px">CONNECTED (' + neighbors.length + ')</div>';
  aside.children[1].textContent = n.title;
  for (const nb of neighbors) {
    const b = document.createElement("button");
    b.className = "item";
    b.textContent = nb.title;
    b.onclick = () => select(nb.id);
    aside.appendChild(b);
  }
}

document.getElementById("q").addEventListener("input", e => { selected = null; aside.classList.remove("open"); render(e.target.value); });
document.getElementById("theme").addEventListener("click", () => document.documentElement.classList.toggle("light"));
window.addEventListener("keydown", e => { if (e.key === "/") { e.preventDefault(); document.getElementById("q").focus(); } });
render();
</script>
</body>
</html>`;
}
