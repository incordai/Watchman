// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { GraphModel } from "../model/graphModel";
import { prettySpace } from "../model/graphModel";
import { CHART_COLORS } from "./charts";

/**
 * The 2D memory graph, ported from the Incord dashboard: a force layout drawn
 * on a canvas, one space at a time. Imperative on purpose — the simulation
 * writes positions every frame, and routing that through React state would
 * re-render the page sixty times a second.
 */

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
const nodeColor = (kind: string) => NODE_COLORS[kind] ?? FALLBACK_COLOR;
const spaceColor = (kind?: string) =>
  (kind && SPACE_COLORS[kind]) || SPACE_COLORS.project;

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

export interface GraphNeighbor {
  id: string;
  title: string;
  color: string;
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
  /** False for the spoke that ties a node to its space root. */
  real: boolean;
}

export interface GraphScene {
  show(model: GraphModel): void;
  focus(id: string): void;
  clearSelection(): void;
  dispose(): void;
}

export function createGraphScene(
  canvas: HTMLCanvasElement,
  onSelect: (detail: GraphDetail | null) => void,
): GraphScene {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 2D context unavailable");

  let nodes: SceneNode[] = [];
  let real: SceneNode[] = [];
  let edges: SceneEdge[] = [];
  let roots = new Map<string, SceneNode>();
  let projOrder: string[] = [];
  let clusters = new Map<string, SceneNode[]>();
  let adj = new Map<string, Set<SceneNode>>();
  let rootKids = new Map<string, Set<SceneNode>>();
  let index = new Map<string, SceneNode>();
  let alpha = 1;
  let raf = 0;
  let width = 0;
  let height = 0;
  let scale = 1;
  let ox = 0;
  let oy = 0;
  let drag: SceneNode | null = null;
  let pan: { x: number; y: number; ox: number; oy: number } | null = null;
  let press: { x: number; y: number; n: SceneNode | null } | null = null;
  let hover: SceneNode | null = null;
  let lit: Set<SceneNode> | null = null;
  let stopped = false;
  let theme = readTheme();

  function readTheme() {
    const root = getComputedStyle(document.documentElement);
    return {
      label: root.getPropertyValue("--color-content").trim() || "#d0d0d0",
      halo: root.getPropertyValue("--color-background-base").trim() || "#171717",
      font: getComputedStyle(canvas).fontFamily || "sans-serif",
    };
  }

  const fit = () => {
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

  function show(model: GraphModel) {
    fit();
    theme = readTheme();
    hover = null;
    lit = null;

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

    // Space roots sit on an ellipse; each space's nodes gather around its root.
    const cx = width / 2;
    const cy = height / 2;
    const rx = width * 0.42;
    const ry = height * 0.4;
    roots = new Map();
    const rootNodes = projOrder.map((proj, i) => {
      const angle = (i / projOrder.length) * 6.283 - 1.5708;
      const x = projOrder.length > 1 ? cx + Math.cos(angle) * rx : cx;
      const y = projOrder.length > 1 ? cy + Math.sin(angle) * ry : cy;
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
        ax: x,
        ay: y,
        x,
        y,
        vx: 0,
        vy: 0,
        hop: 0,
      };
      roots.set(proj, root);
      index.set(root.id, root);
      return root;
    });
    for (const n of members) {
      const root = roots.get(n.proj)!;
      n.x = root.x + (Math.random() * 90 - 45);
      n.y = root.y + (Math.random() * 90 - 45);
      root.deg++;
    }

    edges = [];
    const hasParent = new Set<string>();
    for (const e of model.edges) {
      const s = index.get(e.from);
      const t = index.get(e.to);
      if (s && t) edges.push({ s, t, real: true });
      hasParent.add(e.to);
    }
    // Conversations, and anything nothing else points at, hang off their root.
    for (const n of members) {
      if (n.kind === "Conversation" || !hasParent.has(n.id)) {
        edges.push({ s: n, t: roots.get(n.proj)!, real: false });
      }
    }

    nodes = [...rootNodes, ...members];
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

    // Hop distance from the root, over every edge: each hop is one ring out.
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
    const queue = [...rootNodes];
    for (let head = 0; head < queue.length; head++) {
      const current = queue[head];
      for (const next of around.get(current) ?? []) {
        if (next.hop > current.hop + 1) {
          next.hop = current.hop + 1;
          queue.push(next);
        }
      }
    }

    alpha = 1;
    wake();
  }

  function step() {
    if (stopped) return;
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
      const root = roots.get(p.proj)!;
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
    draw();
    alpha *= 0.985;
    if (alpha < 0.045 && !drag && !pan) {
      raf = 0;
      return;
    }
    raf = requestAnimationFrame(step);
  }

  function wake() {
    if (alpha < 0.5) alpha = 0.5;
    if (!raf && !stopped) raf = requestAnimationFrame(step);
  }

  function redraw() {
    if (!raf) draw();
  }

  function draw() {
    ctx!.clearRect(0, 0, width, height);
    ctx!.save();
    ctx!.translate(ox, oy);
    ctx!.scale(scale, scale);
    for (const e of edges) {
      const hl = hover !== null && (e.s === hover || e.t === hover);
      ctx!.strokeStyle = e.real
        ? hl
          ? "rgba(255,120,60,0.7)"
          : "rgba(190,180,170,0.20)"
        : hl
          ? "rgba(255,120,60,0.6)"
          : "rgba(185,178,170,0.09)";
      ctx!.lineWidth = (hl ? 1.5 : 0.7) / scale;
      ctx!.beginPath();
      ctx!.moveTo(e.s.x, e.s.y);
      ctx!.lineTo(e.t.x, e.t.y);
      ctx!.stroke();
    }
    for (const n of real) {
      const r = 3.5 + Math.sqrt(n.deg) * 1.4;
      const color = nodeColor(n.kind);
      const dim = hover !== null && n !== hover && !(lit && lit.has(n));
      ctx!.globalAlpha = dim ? 0.18 : 1;
      const glow = ctx!.createRadialGradient(n.x, n.y, 0, n.x, n.y, r * 2.2);
      glow.addColorStop(0, color);
      glow.addColorStop(1, "rgba(0,0,0,0)");
      ctx!.fillStyle = glow;
      ctx!.beginPath();
      ctx!.arc(n.x, n.y, r * 2.2, 0, 6.29);
      ctx!.fill();
      ctx!.fillStyle = color;
      if (n.kind === "Folder") {
        // A little folder (tab + body), not a dot: the tree reads at a glance.
        const w = Math.max(9, r * 2.4);
        const h = Math.max(6.5, r * 1.7);
        ctx!.beginPath();
        ctx!.roundRect(n.x - w / 2, n.y - h / 2 - h * 0.3, w * 0.44, h * 0.34, 1.2);
        ctx!.fill();
        ctx!.beginPath();
        ctx!.roundRect(n.x - w / 2, n.y - h / 2, w, h, 1.6);
        ctx!.fill();
      } else {
        ctx!.beginPath();
        ctx!.arc(n.x, n.y, r, 0, 6.29);
        ctx!.fill();
      }
      if ((n === hover || (lit && lit.has(n))) && scale > 0.4) {
        ctx!.globalAlpha = 0.95;
        ctx!.fillStyle = theme.label;
        ctx!.font = `600 10.5px ${theme.font}`;
        ctx!.fillText(clip(n.title, 26), n.x + r + 3, n.y + 3.5);
      }
    }
    ctx!.globalAlpha = 1;

    // Labels placed greedily, biggest space first; one that would collide with
    // a placed label is skipped and surfaces on hover instead.
    const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
    const ordered = [...projOrder].sort(
      (a, b) => roots.get(b)!.deg - roots.get(a)!.deg,
    );
    ctx!.font = `700 13px ${theme.font}`;
    for (const proj of ordered) {
      const root = roots.get(proj)!;
      const color = spaceColor(root.skind);
      const rr = 9 + Math.sqrt(root.deg);
      const glow = ctx!.createRadialGradient(root.x, root.y, 0, root.x, root.y, rr * 2.6);
      glow.addColorStop(0, color);
      glow.addColorStop(1, "rgba(0,0,0,0)");
      ctx!.fillStyle = glow;
      ctx!.beginPath();
      ctx!.arc(root.x, root.y, rr * 2.6, 0, 6.29);
      ctx!.fill();
      ctx!.fillStyle = color;
      ctx!.beginPath();
      ctx!.arc(root.x, root.y, rr, 0, 6.29);
      ctx!.fill();
      ctx!.strokeStyle = "rgba(255,255,255,0.55)";
      ctx!.lineWidth = 1.4 / scale;
      ctx!.stroke();

      if (scale <= 0.25) continue;
      const text = prettySpace(proj);
      const half = ctx!.measureText(text).width / 2 + 3;
      const ly = root.y - rr - 8;
      const padY = 7 / scale;
      const box = { x0: root.x - half, y0: ly - padY, x1: root.x + half, y1: ly + padY };
      if (placed.some((q) => box.x0 < q.x1 && box.x1 > q.x0 && box.y0 < q.y1 && box.y1 > q.y0)) {
        continue;
      }
      placed.push(box);
      ctx!.textAlign = "center";
      ctx!.lineWidth = 3 / scale;
      ctx!.strokeStyle = theme.halo;
      ctx!.strokeText(text, root.x, ly);
      ctx!.fillStyle = theme.label;
      ctx!.fillText(text, root.x, ly);
      ctx!.textAlign = "left";
    }
    ctx!.restore();
  }

  function nodeAt(px: number, py: number): SceneNode | null {
    const g = toGraph(px, py);
    let best: SceneNode | null = null;
    let bestDistance = Infinity;
    for (const n of nodes) {
      const r = 4 + Math.sqrt(n.deg) * 1.7 + 6;
      const dx = n.x - g.x;
      const dy = n.y - g.y;
      const d = dx * dx + dy * dy;
      if (d < r * r && d < bestDistance) {
        bestDistance = d;
        best = n;
      }
    }
    return best;
  }

  const neighbor = (n: SceneNode): GraphNeighbor => ({
    id: n.id,
    title: clip(n.title, 42),
    color: nodeColor(n.kind),
  });

  function openDetail(n: SceneNode) {
    if (n.isHub) {
      const members = clusters.get(n.proj) ?? [];
      const byKind = new Map<string, number>();
      for (const m of members) byKind.set(m.kind, (byKind.get(m.kind) ?? 0) + 1);
      // Light only the root's own lane, not the whole cluster.
      hover = n;
      lit = rootKids.get(n.id) ?? new Set(members);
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
      redraw();
      return;
    }
    const set = adj.get(n.id) ?? new Set<SceneNode>();
    hover = n;
    lit = set;
    onSelect({
      id: n.id,
      title: n.title,
      kind: KIND_LABELS[n.kind] ?? n.kind,
      isConversation: n.kind === "Conversation",
      color: nodeColor(n.kind),
      meta: `${n.deg} link${n.deg === 1 ? "" : "s"}${
        n.ts ? ` · ${new Date(n.ts * 1000).toLocaleString()}` : ""
      }`,
      neighbors: [...set].slice(0, 60).map(neighbor),
    });
    redraw();
  }

  function focus(id: string) {
    const n = index.get(id);
    if (!n) return;
    openDetail(n);
    ox = width / 2 - n.x * scale;
    oy = height / 2 - n.y * scale;
    redraw();
  }

  function clearSelection() {
    hover = null;
    lit = null;
    redraw();
  }

  const pointer = (ev: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    return { px: ev.clientX - rect.left, py: ev.clientY - rect.top, rect };
  };

  const onDown = (ev: MouseEvent) => {
    const { px, py } = pointer(ev);
    const n = nodeAt(px, py);
    if (n) drag = n;
    else pan = { x: ev.clientX, y: ev.clientY, ox, oy };
    press = { x: ev.clientX, y: ev.clientY, n };
    wake();
  };
  const onMove = (ev: MouseEvent) => {
    const { px, py, rect } = pointer(ev);
    if (drag) {
      const g = toGraph(px, py);
      drag.x = g.x;
      drag.y = g.y;
      drag.vx = 0;
      drag.vy = 0;
      wake();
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
      lit = n ? (n.isHub ? (rootKids.get(n.id) ?? null) : (adj.get(n.id) ?? null)) : null;
      redraw();
    }
  };
  const onUp = (ev: MouseEvent) => {
    if (press) {
      const dx = ev.clientX - press.x;
      const dy = ev.clientY - press.y;
      if (press.n && dx * dx + dy * dy < 25) openDetail(press.n);
    }
    drag = null;
    pan = null;
    press = null;
  };
  const onWheel = (ev: WheelEvent) => {
    ev.preventDefault();
    const { px, py } = pointer(ev);
    const next = Math.max(0.2, Math.min(4, scale * (ev.deltaY < 0 ? 1.1 : 0.9)));
    ox = px - (px - ox) * (next / scale);
    oy = py - (py - oy) * (next / scale);
    scale = next;
    redraw();
  };

  // The pane, not the window, decides the canvas size: opening the sidebar or
  // the detail drawer changes it without any window resize.
  let resizeTimer = 0;
  const observer = new ResizeObserver(() => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      fit();
      wake();
    }, 120);
  });
  observer.observe(canvas);

  canvas.addEventListener("mousedown", onDown);
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
  canvas.addEventListener("wheel", onWheel, { passive: false });

  return {
    show,
    focus,
    clearSelection,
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
