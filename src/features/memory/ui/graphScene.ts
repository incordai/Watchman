// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Archify-grade 2D Memory Graph Canvas engine (Star Map, Layered, Force)
 *
 * Imperative high-DPI Canvas 2D renderer for Watchman's Memory Graph (`GraphPage.tsx`).
 * Supports:
 *   - Radial Star Map with bundled quadratic chords & sector arc labels
 *   - Deterministic Layered Hierarchy with cubic bezier connectors
 *   - Force cluster layout
 *   - Pinned selection (separate from hover), multi-hop Reach, and shortest-path Route trace
 *   - Cycle halos & audit issue count badges
 *   - Interactive Radar Minimap & 1200x630 PNG Share Card export
 */

import type { GraphModel } from "../model/graphModel";
import { prettySpace } from "../model/graphModel";
import {
  computeLayeredLayout,
  computeReach,
  computeStarMapLayout,
  edgeKey,
  type GraphLayoutMode,
  type ReachDirection,
  type RouteResult,
  type StarSector,
} from "../model/graphAnalytics";
import { CHART_COLORS } from "./charts";

/** Node colour per kind. The legend reads the same table, so it cannot lie. */
export const NODE_COLORS: Record<string, string> = {
  Tag: CHART_COLORS.topic,
  Conversation: CHART_COLORS.conversation,
  File: CHART_COLORS.file,
  Folder: "#d9a13d",
};

/** Space (root) colour per space kind. */
export const SPACE_COLORS: Record<string, string> = {
  project: CHART_COLORS.project,
  chat: CHART_COLORS.chat,
  company: CHART_COLORS.company,
  user: "#d6409f",
  agent: "#8b93a7",
  source: CHART_COLORS.topic,
  shared: "#8a8a8a",
};

export const KIND_LABELS: Record<string, string> = {
  Tag: "Topic",
  Conversation: "Conversation",
  File: "File",
  Folder: "Folder",
};

const FALLBACK_COLOR = "#8a8a8a";
export const nodeColor = (kind: string) => NODE_COLORS[kind] ?? FALLBACK_COLOR;
export const spaceColor = (kind?: string) =>
  (kind && SPACE_COLORS[kind]) || SPACE_COLORS.project;

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

export interface GraphNeighbor {
  id: string;
  title: string;
  color: string;
  kind?: string;
}

export interface GraphDetail {
  id: string;
  title: string;
  /** "Conversation", "File"… or "<kind> space" for a space root. */
  kind: string;
  isConversation: boolean;
  color: string;
  meta: string;
  neighbors: GraphNeighbor[];
}

export interface SceneOverlayOptions {
  layout: Exclude<GraphLayoutMode, "atlas3d">;
  reachDirection: ReachDirection;
  route: RouteResult | null;
  cycleIds: ReadonlySet<string>;
  issueCounts: ReadonlyMap<string, number>;
  showMinimap: boolean;
}

interface SceneNode {
  id: string;
  kind: string;
  title: string;
  proj: string;
  skind?: string;
  ts: number;
  deg: number;
  isHub: boolean;
  ax: number;
  ay: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  hop: number;
}

interface SceneEdge {
  s: SceneNode;
  t: SceneNode;
  key: string;
  /** False for the spoke that ties a node to its space root (used only in force layout). */
  real: boolean;
}

export interface GraphScene {
  show(model: GraphModel, options: SceneOverlayOptions): void;
  updateOverlay(options: SceneOverlayOptions): void;
  focus(id: string): void;
  clearSelection(): void;
  zoomBy(factor: number): void;
  fitView(): void;
  exportPngDataUrl(title: string, subtitle: string): string | null;
  dispose(): void;
}

const MINIMAP_W = 164;
const MINIMAP_H = 112;
const MINIMAP_PAD = 14;

export function createGraphScene(
  canvas: HTMLCanvasElement,
  onSelect: (detail: GraphDetail | null) => void,
): GraphScene {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 2D context unavailable");

  let currentModel: GraphModel = { nodes: [], edges: [] };
  let overlay: SceneOverlayOptions = {
    layout: "star",
    reachDirection: "both",
    route: null,
    cycleIds: new Set(),
    issueCounts: new Map(),
    showMinimap: true,
  };

  let nodes: SceneNode[] = [];
  let real: SceneNode[] = [];
  let edges: SceneEdge[] = [];
  let roots = new Map<string, SceneNode>();
  let projOrder: string[] = [];
  let clusters = new Map<string, SceneNode[]>();
  let adj = new Map<string, Set<SceneNode>>();
  let rootKids = new Map<string, Set<SceneNode>>();
  let index = new Map<string, SceneNode>();
  let starSectors: StarSector[] = [];
  let starOuterRadius = 240;
  let starCenter = { x: 400, y: 300 };

  let alpha = 0;
  let raf = 0;
  let tracePhase = 0;
  let width = 0;
  let height = 0;
  let scale = 1;
  let ox = 0;
  let oy = 0;
  let drag: SceneNode | null = null;
  let pan: { x: number; y: number; ox: number; oy: number } | null = null;
  let press: { x: number; y: number; n: SceneNode | null } | null = null;
  let hover: SceneNode | null = null;
  let selected: SceneNode | null = null;
  let litNodes: Set<string> | null = null;
  let litEdges: Set<string> | null = null;
  let stopped = false;
  let theme = readTheme();

  const reducedMotion = () =>
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  function readTheme() {
    const root = getComputedStyle(document.documentElement);
    return {
      label: root.getPropertyValue("--color-content").trim() || "#d6d8df",
      halo: root.getPropertyValue("--color-background-base").trim() || "#17171a",
      accent: root.getPropertyValue("--color-accent").trim() || "#d97757",
      font: getComputedStyle(canvas).fontFamily || "system-ui, sans-serif",
    };
  }

  const fitCanvas = () => {
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    width = rect.width;
    height = rect.height;
  };

  const toGraph = (px: number, py: number) => ({
    x: (px - ox) / scale,
    y: (py - oy) / scale,
  });

  function graphBounds() {
    if (nodes.length === 0) return { minX: 0, minY: 0, maxX: width || 800, maxY: height || 600 };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      if (n.x < minX) minX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.x > maxX) maxX = n.x;
      if (n.y > maxY) maxY = n.y;
    }
    const pad = overlay.layout === "star" ? 80 : 60;
    return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
  }

  function fitView() {
    if (width <= 0 || height <= 0 || nodes.length === 0) return;
    const b = graphBounds();
    const bw = Math.max(120, b.maxX - b.minX);
    const bh = Math.max(120, b.maxY - b.minY);
    scale = Math.max(0.25, Math.min(1.6, Math.min(width / bw, height / bh) * 0.92));
    ox = width / 2 - ((b.minX + b.maxX) / 2) * scale;
    oy = height / 2 - ((b.minY + b.maxY) / 2) * scale;
    redraw();
  }

  function recomputeHighlights() {
    if (overlay.route && overlay.route.nodeIds.length > 0) {
      litNodes = new Set(overlay.route.nodeIds);
      litEdges = new Set(overlay.route.edgeKeys);
      return;
    }
    const active = selected ?? hover;
    if (!active) {
      litNodes = null;
      litEdges = null;
      return;
    }
    if (active.isHub) {
      const kids = rootKids.get(active.id) ?? new Set(clusters.get(active.proj) ?? []);
      litNodes = new Set([active.id, ...[...kids].map((k) => k.id)]);
      litEdges = new Set();
      return;
    }
    const reach = computeReach(currentModel, active.id, overlay.reachDirection, 3);
    litNodes = new Set(reach.hops.keys());
    litEdges = reach.edgeKeys;
  }

  function applyLayoutPositions() {
    const w = Math.max(640, width);
    const h = Math.max(460, height);
    starSectors = [];
    if (overlay.layout === "star") {
      const layout = computeStarMapLayout(currentModel, w, h);
      starSectors = layout.sectors;
      starOuterRadius = layout.outerRadius;
      starCenter = { x: w / 2, y: h / 2 };
      for (const n of real) {
        const p = layout.positions.get(n.id);
        if (p) {
          n.x = p.x;
          n.y = p.y;
          n.vx = 0;
          n.vy = 0;
        }
      }
      nodes = [...real];
      alpha = 0;
      fitView();
      return;
    }

    if (overlay.layout === "layered") {
      const layout = computeLayeredLayout(currentModel, w, h);
      for (const n of real) {
        const p = layout.positions.get(n.id);
        if (p) {
          n.x = p.x;
          n.y = p.y;
          n.vx = 0;
          n.vy = 0;
        }
      }
      nodes = [...real];
      alpha = 0;
      fitView();
      return;
    }

    // Force layout includes space root hubs
    const rootList = [...roots.values()];
    const cx = w / 2;
    const cy = h / 2;
    const rx = w * 0.36;
    const ry = h * 0.34;
    rootList.forEach((root, i) => {
      const angle = (i / Math.max(1, rootList.length)) * Math.PI * 2 - Math.PI / 2;
      root.ax = rootList.length > 1 ? cx + Math.cos(angle) * rx : cx;
      root.ay = rootList.length > 1 ? cy + Math.sin(angle) * ry : cy;
      root.x = root.ax;
      root.y = root.ay;
    });
    for (const n of real) {
      const root = roots.get(n.proj);
      if (root) {
        n.x = root.x + (Math.random() * 120 - 60);
        n.y = root.y + (Math.random() * 120 - 60);
        n.vx = 0;
        n.vy = 0;
      }
    }
    nodes = [...rootList, ...real];
    alpha = 1;
    ox = 0;
    oy = 0;
    scale = 1;
    wake();
  }

  function show(model: GraphModel, nextOverlay: SceneOverlayOptions) {
    fitCanvas();
    theme = readTheme();
    currentModel = model;
    overlay = nextOverlay;
    hover = null;
    const prevSelectedId = selected?.id ?? null;

    const members: SceneNode[] = model.nodes.map((n) => ({
      id: n.id,
      kind: n.kind,
      title: n.title,
      proj: n.proj,
      skind: n.skind,
      ts: n.ts ?? 0,
      deg: n.deg,
      isHub: false,
      ax: 0,
      ay: 0,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      hop: 999,
    }));
    index = new Map(members.map((n) => [n.id, n]));
    projOrder = [...new Set(members.map((n) => n.proj))];
    roots = new Map();
    for (const proj of projOrder) {
      const kind =
        members.find((n) => n.proj === proj && n.skind)?.skind ??
        (proj === "(shared)" ? "shared" : "project");
      const root: SceneNode = {
        id: `root:${proj}`,
        kind: "Space",
        title: proj,
        proj,
        skind: kind,
        ts: 0,
        deg: 0,
        isHub: true,
        ax: width / 2,
        ay: height / 2,
        x: width / 2,
        y: height / 2,
        vx: 0,
        vy: 0,
        hop: 0,
      };
      roots.set(proj, root);
      index.set(root.id, root);
    }
    for (const n of members) {
      const r = roots.get(n.proj);
      if (r) r.deg++;
    }

    edges = [];
    const hasParent = new Set<string>();
    for (const e of model.edges) {
      const s = index.get(e.from);
      const t = index.get(e.to);
      if (s && t) edges.push({ s, t, key: edgeKey(e.from, e.to), real: true });
      hasParent.add(e.to);
    }
    for (const n of members) {
      if (n.kind === "Conversation" || !hasParent.has(n.id)) {
        const root = roots.get(n.proj);
        if (root) edges.push({ s: n, t: root, key: edgeKey(n.id, root.id), real: false });
      }
    }

    real = members;
    clusters = new Map(projOrder.map((p) => [p, [] as SceneNode[]]));
    for (const n of members) clusters.get(n.proj)!.push(n);
    adj = new Map();
    rootKids = new Map();
    const link = (map: Map<string, Set<SceneNode>>, key: string, n: SceneNode) => {
      const set = map.get(key);
      if (set) set.add(n);
      else map.set(key, new Set([n]));
    };
    for (const e of edges) {
      if (e.real) {
        link(adj, e.s.id, e.t);
        link(adj, e.t.id, e.s);
      } else {
        link(rootKids, e.t.id, e.s);
      }
    }

    // BFS hop distance for force rings
    const around = new Map<SceneNode, SceneNode[]>();
    const connect = (from: SceneNode, to: SceneNode) => {
      const list = around.get(from);
      if (list) list.push(to);
      else around.set(from, [to]);
    };
    for (const e of edges) {
      connect(e.s, e.t);
      connect(e.t, e.s);
    }
    const queue = [...roots.values()];
    for (let head = 0; head < queue.length; head++) {
      const cur = queue[head];
      for (const next of around.get(cur) ?? []) {
        if (next.hop > cur.hop + 1) {
          next.hop = cur.hop + 1;
          queue.push(next);
        }
      }
    }

    selected = prevSelectedId ? (index.get(prevSelectedId) ?? null) : null;
    applyLayoutPositions();
    recomputeHighlights();
    ensureAnimationLoop();
  }

  function updateOverlay(nextOverlay: SceneOverlayOptions) {
    const layoutChanged = nextOverlay.layout !== overlay.layout;
    overlay = nextOverlay;
    if (layoutChanged) {
      applyLayoutPositions();
    }
    recomputeHighlights();
    ensureAnimationLoop();
  }

  function needsTraceLoop(): boolean {
    if (reducedMotion()) return false;
    return Boolean(
      (overlay.route && overlay.route.edgeKeys.size > 0) ||
        (selected && litEdges && litEdges.size > 0 && litEdges.size <= 60),
    );
  }

  function ensureAnimationLoop() {
    if (stopped) return;
    if ((overlay.layout === "force" && alpha >= 0.045) || needsTraceLoop()) {
      if (!raf) raf = requestAnimationFrame(tick);
    } else {
      draw();
    }
  }

  function stepForce() {
    const a = alpha;
    const rootList = projOrder.map((p) => roots.get(p)!);
    for (let i = 0; i < rootList.length; i++) {
      const p = rootList[i];
      for (let j = i + 1; j < rootList.length; j++) {
        const q = rootList[j];
        const dx = p.x - q.x;
        const dy = p.y - q.y;
        const d2 = dx * dx + dy * dy || 1;
        if (d2 < 40000) {
          const d = Math.sqrt(d2);
          const f = (22000 * a) / d2;
          p.vx += (dx / d) * f;
          p.vy += (dy / d) * f;
          q.vx -= (dx / d) * f;
          q.vy -= (dy / d) * f;
        }
      }
      p.vx += (p.ax - p.x) * 0.1 * a;
      p.vy += (p.ay - p.y) * 0.1 * a;
    }
    for (const cluster of clusters.values()) {
      for (let i = 0; i < cluster.length; i++) {
        const p = cluster[i];
        for (let j = i + 1; j < cluster.length; j++) {
          const q = cluster[j];
          const dx = p.x - q.x;
          const dy = p.y - q.y;
          const d2 = Math.max(0.01, dx * dx + dy * dy);
          if (d2 < 6400) {
            const d = Math.sqrt(d2);
            const f = (700 * a) / d2;
            p.vx += (dx / d) * f;
            p.vy += (dy / d) * f;
            q.vx -= (dx / d) * f;
            q.vy -= (dy / d) * f;
          }
        }
      }
    }
    for (const p of nodes) {
      if (p.isHub) continue;
      const root = roots.get(p.proj);
      if (!root) continue;
      const dx = p.x - root.x;
      const dy = p.y - root.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const ring = p.hop && p.hop < 999 ? p.hop : 4;
      const f = ((d - ring * 85) * 0.08 * a) / d;
      p.vx -= dx * f;
      p.vy -= dy * f;
    }
    for (const p of nodes) {
      if (p === drag) continue;
      p.vx *= 0.84;
      p.vy *= 0.84;
      p.x += p.vx;
      p.y += p.vy;
    }
    alpha *= 0.985;
  }

  function tick() {
    if (stopped) {
      raf = 0;
      return;
    }
    if (overlay.layout === "force" && alpha >= 0.045) {
      stepForce();
    }
    if (needsTraceLoop()) {
      tracePhase = (tracePhase + 0.016) % 1;
    }
    draw();
    const keepGoing =
      (overlay.layout === "force" && (alpha >= 0.045 || drag !== null)) || needsTraceLoop();
    if (keepGoing) {
      raf = requestAnimationFrame(tick);
    } else {
      raf = 0;
    }
  }

  function wake() {
    if (overlay.layout === "force" && alpha < 0.5) alpha = 0.5;
    ensureAnimationLoop();
  }

  function redraw() {
    if (!raf) draw();
  }

  function drawEdgeCurve(
    targetCtx: CanvasRenderingContext2D,
    e: SceneEdge,
    isRoute: boolean,
    isLit: boolean,
    dimmed: boolean,
    lineScale: number,
  ) {
    targetCtx.beginPath();
    if (overlay.layout === "star") {
      // Archify-style bundled chord pulled smoothly toward ring center
      const mx = (e.s.x + e.t.x) * 0.5 * 0.36 + starCenter.x * 0.64;
      const my = (e.s.y + e.t.y) * 0.5 * 0.36 + starCenter.y * 0.64;
      targetCtx.moveTo(e.s.x, e.s.y);
      targetCtx.quadraticCurveTo(mx, my, e.t.x, e.t.y);
      targetCtx.stroke();
      if ((isRoute || isLit) && needsTraceLoop()) {
        const t = tracePhase;
        const inv = 1 - t;
        const px = inv * inv * e.s.x + 2 * inv * t * mx + t * t * e.t.x;
        const py = inv * inv * e.s.y + 2 * inv * t * my + t * t * e.t.y;
        targetCtx.save();
        targetCtx.fillStyle = isRoute ? "#fbbf24" : theme.accent;
        targetCtx.beginPath();
        targetCtx.arc(px, py, (isRoute ? 3.2 : 2.3) / lineScale, 0, Math.PI * 2);
        targetCtx.fill();
        targetCtx.restore();
      }
      return;
    }
    if (overlay.layout === "layered") {
      const midY = (e.s.y + e.t.y) / 2;
      targetCtx.moveTo(e.s.x, e.s.y);
      targetCtx.bezierCurveTo(e.s.x, midY, e.t.x, midY, e.t.x, e.t.y);
      targetCtx.stroke();
      if ((isRoute || isLit) && !dimmed && needsTraceLoop()) {
        const t = tracePhase;
        const inv = 1 - t;
        const px =
          inv * inv * inv * e.s.x +
          3 * inv * inv * t * e.s.x +
          3 * inv * t * t * e.t.x +
          t * t * t * e.t.x;
        const py =
          inv * inv * inv * e.s.y +
          3 * inv * inv * t * midY +
          3 * inv * t * t * midY +
          t * t * t * e.t.y;
        targetCtx.save();
        targetCtx.fillStyle = isRoute ? "#fbbf24" : theme.accent;
        targetCtx.beginPath();
        targetCtx.arc(px, py, (isRoute ? 3.2 : 2.3) / lineScale, 0, Math.PI * 2);
        targetCtx.fill();
        targetCtx.restore();
      }
      return;
    }
    targetCtx.moveTo(e.s.x, e.s.y);
    targetCtx.lineTo(e.t.x, e.t.y);
    targetCtx.stroke();
  }

  function renderGraphToContext(
    targetCtx: CanvasRenderingContext2D,
    w: number,
    h: number,
    viewOx: number,
    viewOy: number,
    viewScale: number,
    drawMinimapOverlay: boolean,
  ) {
    targetCtx.clearRect(0, 0, w, h);
    targetCtx.save();
    targetCtx.translate(viewOx, viewOy);
    targetCtx.scale(viewScale, viewScale);

    // 1. Star Map orbital ring & sector arcs
    if (overlay.layout === "star" && starSectors.length > 0) {
      targetCtx.save();
      targetCtx.strokeStyle = "rgba(155, 160, 175, 0.14)";
      targetCtx.lineWidth = 1 / viewScale;
      targetCtx.setLineDash([4 / viewScale, 6 / viewScale]);
      targetCtx.beginPath();
      targetCtx.arc(starCenter.x, starCenter.y, starOuterRadius, 0, Math.PI * 2);
      targetCtx.stroke();
      targetCtx.setLineDash([]);

      for (const s of starSectors) {
        const arcR = starOuterRadius + 14;
        targetCtx.strokeStyle = nodeColor(s.kind);
        targetCtx.globalAlpha = 0.45;
        targetCtx.lineWidth = 3 / viewScale;
        targetCtx.beginPath();
        targetCtx.arc(starCenter.x, starCenter.y, arcR, s.startAngle, s.endAngle);
        targetCtx.stroke();

        const lblR = starOuterRadius + 30;
        const lx = starCenter.x + Math.cos(s.midAngle) * lblR;
        const ly = starCenter.y + Math.sin(s.midAngle) * lblR;
        targetCtx.globalAlpha = 0.78;
        targetCtx.fillStyle = theme.label;
        targetCtx.font = `600 ${Math.max(9.5, 11 / Math.sqrt(viewScale))}px ${theme.font}`;
        targetCtx.textAlign = Math.cos(s.midAngle) > 0.25 ? "left" : Math.cos(s.midAngle) < -0.25 ? "right" : "center";
        targetCtx.textBaseline = "middle";
        targetCtx.fillText(`${clip(s.label, 18)} (${s.count})`, lx, ly);
      }
      targetCtx.restore();
    }

    const filtering = litNodes !== null;
    const routeEdges = overlay.route?.edgeKeys ?? null;

    // 2. Edges (draw dim/normal first, then lit/route on top)
    const normalEdges: SceneEdge[] = [];
    const accentEdges: SceneEdge[] = [];
    for (const e of edges) {
      if (!e.real && overlay.layout !== "force") continue;
      const isRoute = Boolean(routeEdges && routeEdges.has(e.key));
      const isLit = isRoute || Boolean(litEdges && litEdges.has(e.key));
      if (isLit) accentEdges.push(e);
      else normalEdges.push(e);
    }

    for (const e of normalEdges) {
      targetCtx.strokeStyle = e.real
        ? filtering
          ? "rgba(170,175,188,0.06)"
          : "rgba(180,184,196,0.18)"
        : "rgba(180,178,172,0.08)";
      targetCtx.lineWidth = (e.real ? 0.85 : 0.6) / viewScale;
      drawEdgeCurve(targetCtx, e, false, false, filtering, viewScale);
    }
    for (const e of accentEdges) {
      const isRoute = Boolean(routeEdges && routeEdges.has(e.key));
      targetCtx.strokeStyle = isRoute ? "rgba(251, 191, 36, 0.92)" : "rgba(217, 119, 87, 0.78)";
      targetCtx.lineWidth = (isRoute ? 2.4 : 1.65) / viewScale;
      drawEdgeCurve(targetCtx, e, isRoute, true, false, viewScale);
    }

    // 3. Nodes + cycle halos + issue count badges + collision-free labels
    const placedLabels: { x0: number; y0: number; x1: number; y1: number }[] = [];
    const drawNodeList = [...real].sort((a, b) => b.deg - a.deg);
    for (const n of drawNodeList) {
      const isSelected = selected?.id === n.id;
      const isHover = hover?.id === n.id;
      const isRouteNode = Boolean(overlay.route && overlay.route.nodeIds.includes(n.id));
      const isLit = !filtering || Boolean(litNodes && litNodes.has(n.id));
      const inCycle = overlay.cycleIds.has(n.id);
      const issues = overlay.issueCounts.get(n.id) ?? 0;

      const r = (overlay.layout === "star" ? 4.4 : 4) + Math.sqrt(Math.max(1, n.deg)) * 1.45;
      const color = nodeColor(n.kind);
      targetCtx.globalAlpha = isLit ? 1 : 0.14;

      if (isSelected || isRouteNode || isHover) {
        const glow = targetCtx.createRadialGradient(n.x, n.y, 0, n.x, n.y, r * 2.8);
        glow.addColorStop(0, isRouteNode ? "#fbbf24" : color);
        glow.addColorStop(1, "rgba(0,0,0,0)");
        targetCtx.fillStyle = glow;
        targetCtx.beginPath();
        targetCtx.arc(n.x, n.y, r * 2.8, 0, Math.PI * 2);
        targetCtx.fill();
      }

      // Cycle ring indicator
      if (inCycle && isLit) {
        targetCtx.strokeStyle = "#f59e0b";
        targetCtx.lineWidth = 1.8 / viewScale;
        targetCtx.beginPath();
        targetCtx.arc(n.x, n.y, r + 3.2 / viewScale, 0, Math.PI * 2);
        targetCtx.stroke();
      }

      targetCtx.fillStyle = color;
      if (n.kind === "Folder") {
        const fw = Math.max(9.5, r * 2.3);
        const fh = Math.max(7, r * 1.65);
        targetCtx.beginPath();
        targetCtx.roundRect(n.x - fw / 2, n.y - fh / 2 - fh * 0.28, fw * 0.44, fh * 0.34, 1.4);
        targetCtx.fill();
        targetCtx.beginPath();
        targetCtx.roundRect(n.x - fw / 2, n.y - fh / 2, fw, fh, 1.8);
        targetCtx.fill();
      } else {
        targetCtx.beginPath();
        targetCtx.arc(n.x, n.y, r, 0, Math.PI * 2);
        targetCtx.fill();
      }

      if (isSelected || isRouteNode) {
        targetCtx.strokeStyle = isRouteNode ? "#fbbf24" : "#ffffff";
        targetCtx.lineWidth = 2 / viewScale;
        targetCtx.beginPath();
        targetCtx.arc(n.x, n.y, r + 1.2 / viewScale, 0, Math.PI * 2);
        targetCtx.stroke();
      }

      // Audit issue count badge (Archify Diagnosis overlay)
      if (issues > 0 && isLit) {
        const bx = n.x + r * 0.85;
        const by = n.y - r * 0.85;
        const br = Math.max(6.5, 7 / Math.sqrt(viewScale));
        targetCtx.fillStyle = "#ef4444";
        targetCtx.beginPath();
        targetCtx.arc(bx, by, br, 0, Math.PI * 2);
        targetCtx.fill();
        targetCtx.fillStyle = "#ffffff";
        targetCtx.font = `700 ${Math.max(8, 9 / Math.sqrt(viewScale))}px ${theme.font}`;
        targetCtx.textAlign = "center";
        targetCtx.textBaseline = "middle";
        targetCtx.fillText(issues > 9 ? "9+" : String(issues), bx, by + 0.5);
      }

      // Labels: always show for selected/hover/route; greedily show top connected hubs when uncrowded
      const priorityLabel = isSelected || isHover || isRouteNode;
      const ambientLabel = isLit && (filtering || n.deg >= 4) && viewScale > 0.42;
      if (priorityLabel || ambientLabel) {
        const text = clip(n.title, priorityLabel ? 34 : 24);
        targetCtx.font = `${priorityLabel ? 700 : 500} ${10.5}px ${theme.font}`;
        const tw = targetCtx.measureText(text).width;
        const lx = n.x + r + 5;
        const ly = n.y + 3.5;
        const box = { x0: lx - 2, y0: ly - 11, x1: lx + tw + 4, y1: ly + 3 };
        const collides =
          !priorityLabel &&
          placedLabels.some((q) => box.x0 < q.x1 && box.x1 > q.x0 && box.y0 < q.y1 && box.y1 > q.y0);
        if (!collides) {
          placedLabels.push(box);
          targetCtx.globalAlpha = priorityLabel ? 1 : 0.88;
          targetCtx.textAlign = "left";
          targetCtx.textBaseline = "alphabetic";
          targetCtx.lineWidth = 3 / viewScale;
          targetCtx.strokeStyle = theme.halo;
          targetCtx.strokeText(text, lx, ly);
          targetCtx.fillStyle = theme.label;
          targetCtx.fillText(text, lx, ly);
        }
      }
    }
    targetCtx.globalAlpha = 1;

    // 4. Force-layout space hubs
    if (overlay.layout === "force") {
      for (const proj of projOrder) {
        const root = roots.get(proj);
        if (!root) continue;
        const color = spaceColor(root.skind);
        const rr = 9 + Math.sqrt(root.deg);
        targetCtx.fillStyle = color;
        targetCtx.beginPath();
        targetCtx.arc(root.x, root.y, rr, 0, Math.PI * 2);
        targetCtx.fill();
        targetCtx.strokeStyle = "rgba(255,255,255,0.55)";
        targetCtx.lineWidth = 1.4 / viewScale;
        targetCtx.stroke();
        targetCtx.font = `700 12.5px ${theme.font}`;
        targetCtx.textAlign = "center";
        targetCtx.fillStyle = theme.label;
        targetCtx.fillText(prettySpace(proj), root.x, root.y - rr - 8);
      }
    }

    targetCtx.restore();

    // 5. Live Overview Radar Minimap (bottom-left)
    if (drawMinimapOverlay && overlay.showMinimap && nodes.length > 0 && w > 420 && h > 280) {
      drawMinimap(targetCtx, w, h);
    }
  }

  function minimapRect(h: number) {
    return { x: MINIMAP_PAD, y: h - MINIMAP_H - MINIMAP_PAD, w: MINIMAP_W, h: MINIMAP_H };
  }

  function drawMinimap(targetCtx: CanvasRenderingContext2D, _w: number, h: number) {
    const r = minimapRect(h);
    const b = graphBounds();
    const bw = Math.max(1, b.maxX - b.minX);
    const bh = Math.max(1, b.maxY - b.minY);
    const ms = Math.min((r.w - 16) / bw, (r.h - 16) / bh);
    const mx = r.x + r.w / 2 - ((b.minX + b.maxX) / 2) * ms;
    const my = r.y + r.h / 2 - ((b.minY + b.maxY) / 2) * ms;

    targetCtx.save();
    targetCtx.fillStyle = "rgba(22, 23, 27, 0.82)";
    targetCtx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    targetCtx.lineWidth = 1;
    targetCtx.beginPath();
    targetCtx.roundRect(r.x, r.y, r.w, r.h, 8);
    targetCtx.fill();
    targetCtx.stroke();

    for (const n of nodes) {
      targetCtx.fillStyle = n.isHub ? spaceColor(n.skind) : nodeColor(n.kind);
      targetCtx.globalAlpha = litNodes && !litNodes.has(n.id) ? 0.2 : 0.9;
      targetCtx.beginPath();
      targetCtx.arc(mx + n.x * ms, my + n.y * ms, n.id === selected?.id ? 2.8 : 1.7, 0, Math.PI * 2);
      targetCtx.fill();
    }

    // Current camera viewport box
    const vx0 = mx + ((0 - ox) / scale) * ms;
    const vy0 = my + ((0 - oy) / scale) * ms;
    const vw = (width / scale) * ms;
    const vh = (height / scale) * ms;
    targetCtx.globalAlpha = 1;
    targetCtx.strokeStyle = theme.accent;
    targetCtx.lineWidth = 1.25;
    targetCtx.strokeRect(
      Math.max(r.x + 2, vx0),
      Math.max(r.y + 2, vy0),
      Math.min(r.w - 4, vw),
      Math.min(r.h - 4, vh),
    );
    targetCtx.restore();
  }

  function draw() {
    renderGraphToContext(ctx!, width, height, ox, oy, scale, true);
  }

  function nodeAt(px: number, py: number): SceneNode | null {
    const g = toGraph(px, py);
    let best: SceneNode | null = null;
    let bestDist = Infinity;
    for (const n of nodes) {
      const r = (5 + Math.sqrt(Math.max(1, n.deg)) * 1.6) + 7 / scale;
      const dx = n.x - g.x;
      const dy = n.y - g.y;
      const d = dx * dx + dy * dy;
      if (d < r * r && d < bestDist) {
        bestDist = d;
        best = n;
      }
    }
    return best;
  }

  const neighbor = (n: SceneNode): GraphNeighbor => ({
    id: n.id,
    title: clip(n.title, 44),
    color: nodeColor(n.kind),
    kind: n.kind,
  });

  function openDetail(n: SceneNode) {
    selected = n;
    recomputeHighlights();
    if (n.isHub) {
      const members = clusters.get(n.proj) ?? [];
      const byKind = new Map<string, number>();
      for (const m of members) byKind.set(m.kind, (byKind.get(m.kind) ?? 0) + 1);
      onSelect({
        id: n.id,
        title: prettySpace(n.proj),
        kind: `${n.skind ?? "project"} space`,
        isConversation: false,
        color: spaceColor(n.skind),
        meta: [
          `${members.length} nodes`,
          ...[...byKind].map(([k, count]) => `${count} ${KIND_LABELS[k] ?? k}`),
        ].join(" · "),
        neighbors: members.slice(0, 120).map(neighbor),
      });
    } else {
      const set = adj.get(n.id) ?? new Set<SceneNode>();
      onSelect({
        id: n.id,
        title: n.title,
        kind: KIND_LABELS[n.kind] ?? n.kind,
        isConversation: n.kind === "Conversation",
        color: nodeColor(n.kind),
        meta: `${n.deg} link${n.deg === 1 ? "" : "s"}${
          n.ts ? ` · ${new Date(n.ts * 1000).toLocaleString()}` : ""
        }`,
        neighbors: [...set].slice(0, 80).map(neighbor),
      });
    }
    ensureAnimationLoop();
  }

  function focus(id: string) {
    const n = index.get(id);
    if (!n) return;
    openDetail(n);
    scale = Math.max(scale, 1.05);
    ox = width / 2 - n.x * scale;
    oy = height / 2 - n.y * scale;
    redraw();
  }

  function clearSelection() {
    selected = null;
    hover = null;
    recomputeHighlights();
    redraw();
  }

  function zoomBy(factor: number) {
    const next = Math.max(0.2, Math.min(4, scale * factor));
    ox = width / 2 - (width / 2 - ox) * (next / scale);
    oy = height / 2 - (height / 2 - oy) * (next / scale);
    scale = next;
    redraw();
  }

  function exportPngDataUrl(title: string, subtitle: string): string | null {
    const outW = 1200;
    const outH = 675;
    const off = document.createElement("canvas");
    off.width = outW;
    off.height = outH;
    const octx = off.getContext("2d");
    if (!octx) return null;

    octx.fillStyle = theme.halo || "#16171a";
    octx.fillRect(0, 0, outW, outH);

    const b = graphBounds();
    const bw = Math.max(120, b.maxX - b.minX);
    const bh = Math.max(120, b.maxY - b.minY);
    const s = Math.min((outW - 80) / bw, (outH - 110) / bh) * 0.92;
    const oox = outW / 2 - ((b.minX + b.maxX) / 2) * s;
    const ooy = (outH + 40) / 2 - ((b.minY + b.maxY) / 2) * s;
    renderGraphToContext(octx, outW, outH, oox, ooy, s, false);

    // Header banner for Archify-style Share Card
    octx.fillStyle = "rgba(22, 23, 27, 0.88)";
    octx.fillRect(0, 0, outW, 54);
    octx.fillStyle = "#eceef2";
    octx.font = `700 17px ${theme.font}`;
    octx.fillText(title, 22, 26);
    octx.fillStyle = "#9aa0ad";
    octx.font = `500 12px ${theme.font}`;
    octx.fillText(subtitle, 22, 44);
    octx.textAlign = "right";
    octx.fillStyle = theme.accent;
    octx.font = `700 12px ${theme.font}`;
    octx.fillText("WATCHMAN ATLAS", outW - 22, 32);
    octx.textAlign = "left";

    return off.toDataURL("image/png");
  }

  const pointer = (ev: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    return { px: ev.clientX - rect.left, py: ev.clientY - rect.top, rect };
  };

  function jumpFromMinimap(px: number, py: number): boolean {
    if (!overlay.showMinimap || width <= 420 || height <= 280) return false;
    const r = minimapRect(height);
    if (px < r.x || px > r.x + r.w || py < r.y || py > r.y + r.h) return false;
    const b = graphBounds();
    const bw = Math.max(1, b.maxX - b.minX);
    const bh = Math.max(1, b.maxY - b.minY);
    const ms = Math.min((r.w - 16) / bw, (r.h - 16) / bh);
    const mx = r.x + r.w / 2 - ((b.minX + b.maxX) / 2) * ms;
    const my = r.y + r.h / 2 - ((b.minY + b.maxY) / 2) * ms;
    const gx = (px - mx) / ms;
    const gy = (py - my) / ms;
    ox = width / 2 - gx * scale;
    oy = height / 2 - gy * scale;
    redraw();
    return true;
  }

  const onDown = (ev: MouseEvent) => {
    const { px, py } = pointer(ev);
    if (jumpFromMinimap(px, py)) return;
    const n = nodeAt(px, py);
    if (n) drag = n;
    else pan = { x: ev.clientX, y: ev.clientY, ox, oy };
    press = { x: ev.clientX, y: ev.clientY, n };
  };

  const onMove = (ev: MouseEvent) => {
    const { px, py, rect } = pointer(ev);
    if (drag) {
      const g = toGraph(px, py);
      drag.x = g.x;
      drag.y = g.y;
      drag.vx = 0;
      drag.vy = 0;
      redraw();
      return;
    }
    if (pan) {
      ox = pan.ox + (ev.clientX - pan.x);
      oy = pan.oy + (ev.clientY - pan.y);
      redraw();
      return;
    }
    const inside = px >= 0 && py >= 0 && px <= rect.width && py <= rect.height;
    const n = inside ? nodeAt(px, py) : null;
    if (n !== hover) {
      hover = n;
      canvas.style.cursor = n ? "pointer" : "grab";
      // Hover only previews when nothing is pinned (`selected` stays locked!).
      if (!selected && !overlay.route) {
        recomputeHighlights();
      }
      redraw();
    }
  };

  const onUp = (ev: MouseEvent) => {
    if (press) {
      const dx = ev.clientX - press.x;
      const dy = ev.clientY - press.y;
      if (dx * dx + dy * dy < 25) {
        if (press.n) {
          openDetail(press.n);
        } else if (selected) {
          // Clicking empty canvas unpins selection cleanly.
          clearSelection();
          onSelect(null);
        }
      }
    }
    drag = null;
    pan = null;
    press = null;
  };

  const onWheel = (ev: WheelEvent) => {
    ev.preventDefault();
    const { px, py } = pointer(ev);
    const next = Math.max(0.2, Math.min(4, scale * (ev.deltaY < 0 ? 1.12 : 0.9)));
    ox = px - (px - ox) * (next / scale);
    oy = py - (py - oy) * (next / scale);
    scale = next;
    redraw();
  };

  let resizeTimer = 0;
  const observer = new ResizeObserver(() => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      fitCanvas();
      if (overlay.layout !== "force") {
        applyLayoutPositions();
      } else {
        redraw();
      }
    }, 120);
  });
  observer.observe(canvas);

  canvas.addEventListener("mousedown", onDown);
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
  canvas.addEventListener("wheel", onWheel, { passive: false });

  return {
    show,
    updateOverlay,
    focus,
    clearSelection,
    zoomBy,
    fitView,
    exportPngDataUrl,
    dispose() {
      stopped = true;
      if (raf) cancelAnimationFrame(raf);
      window.clearTimeout(resizeTimer);
      observer.disconnect();
      canvas.removeEventListener("mousedown", onDown);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      canvas.removeEventListener("wheel", onWheel);
    },
  };
}
