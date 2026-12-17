// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Archify-inspired Typed Software Diagram IR (10 modes + PR Delta + Reach/Route)
 *
 * Pure parser, deterministic layout engine, reach/route graph queries, and SVG exporter
 * for interactive software diagrams inside Watchman Notes, Explainer Pages, and Chat.
 */

export type DiagramType =
  | "architecture"
  | "workflow"
  | "sequence"
  | "dataflow"
  | "lifecycle"
  | "erd"
  | "class"
  | "tree"
  | "timeline"
  | "waterfall";

export type DeltaStatus = "added" | "removed" | "changed" | "moved" | "unchanged";

export interface DiagramNode {
  id: string;
  label: string;
  role?: string;
  group?: string;
  detail?: string;
  /** Optional source code citation pinned to file/line/commit. */
  source?: string;
  /** Optional code-diagnosis issue count overlaid on component. */
  issues?: number;
  /** Optional PR / Architecture Delta status. */
  status?: DeltaStatus;
  /** Optional fields/columns (for ERD/Class) or timing span (for Waterfall/Timeline). */
  fields?: string[];
  startMs?: number;
  durationMs?: number;
  when?: string;
}

export interface DiagramEdge {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
  status?: DeltaStatus;
}

export interface DiagramIr {
  type: DiagramType;
  title: string;
  subtitle?: string;
  nodes: DiagramNode[];
  edges: DiagramEdge[];
}

export interface PositionedDiagramNode extends DiagramNode {
  x: number;
  y: number;
  w: number;
  h: number;
  layer: number;
}

export interface DiagramLayout {
  width: number;
  height: number;
  nodes: PositionedDiagramNode[];
  byId: Map<string, PositionedDiagramNode>;
  groups: { name: string; x: number; y: number; w: number; h: number }[];
}

const VALID_TYPES = new Set<DiagramType>([
  "architecture",
  "workflow",
  "sequence",
  "dataflow",
  "lifecycle",
  "erd",
  "class",
  "tree",
  "timeline",
  "waterfall",
]);

const ROLE_COLORS: Record<string, string> = {
  client: "#60a5fa",
  frontend: "#60a5fa",
  ui: "#60a5fa",
  api: "#d97757",
  service: "#d97757",
  backend: "#d97757",
  worker: "#a78bfa",
  agent: "#a78bfa",
  cache: "#f59e0b",
  queue: "#f59e0b",
  db: "#34d399",
  database: "#34d399",
  storage: "#34d399",
  external: "#94a3b8",
  auth: "#f472b6",
  security: "#f472b6",
};

export function diagramRoleColor(role?: string, status?: DeltaStatus): string {
  if (status === "added") return "#22c55e";
  if (status === "removed") return "#ef4444";
  if (status === "changed") return "#f59e0b";
  if (status === "moved") return "#38bdf8";
  if (!role) return "#60a5fa";
  const key = role.trim().toLowerCase();
  for (const [k, color] of Object.entries(ROLE_COLORS)) {
    if (key.includes(k)) return color;
  }
  return "#818cf8";
}

/** Parse a typed `DiagramIr` from raw JSON string or object; returns `null` if invalid. */
export function parseDiagramIr(raw: unknown): DiagramIr | null {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const rec = obj as Record<string, unknown>;
  const rawType = typeof rec.type === "string" ? rec.type.trim().toLowerCase() : "architecture";
  const type: DiagramType = VALID_TYPES.has(rawType as DiagramType)
    ? (rawType as DiagramType)
    : "architecture";
  const rawNodes = Array.isArray(rec.nodes) ? rec.nodes : [];
  if (rawNodes.length === 0) return null;

  const nodes: DiagramNode[] = [];
  const seen = new Set<string>();
  for (const item of rawNodes) {
    if (!item || typeof item !== "object") continue;
    const n = item as Record<string, unknown>;
    const id = typeof n.id === "string" && n.id.trim() ? n.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    nodes.push({
      id,
      label: typeof n.label === "string" && n.label.trim() ? n.label.trim() : id,
      role: typeof n.role === "string" ? n.role.trim() : undefined,
      group: typeof n.group === "string" ? n.group.trim() : undefined,
      detail: typeof n.detail === "string" ? n.detail.trim() : undefined,
      source: typeof n.source === "string" ? n.source.trim() : undefined,
      issues: typeof n.issues === "number" && n.issues > 0 ? Math.floor(n.issues) : undefined,
      status:
        typeof n.status === "string" &&
        ["added", "removed", "changed", "moved", "unchanged"].includes(n.status)
          ? (n.status as DeltaStatus)
          : undefined,
      fields: Array.isArray(n.fields)
        ? n.fields.filter((f): f is string => typeof f === "string")
        : undefined,
      startMs: typeof n.startMs === "number" ? n.startMs : undefined,
      durationMs: typeof n.durationMs === "number" ? n.durationMs : undefined,
      when: typeof n.when === "string" ? n.when : undefined,
    });
  }
  if (nodes.length === 0) return null;

  const rawEdges = Array.isArray(rec.edges) ? rec.edges : [];
  const edges: DiagramEdge[] = [];
  for (const item of rawEdges) {
    if (!item || typeof item !== "object") continue;
    const e = item as Record<string, unknown>;
    const from = typeof e.from === "string" ? e.from.trim() : "";
    const to = typeof e.to === "string" ? e.to.trim() : "";
    if (!from || !to || !seen.has(from) || !seen.has(to)) continue;
    edges.push({
      from,
      to,
      label: typeof e.label === "string" ? e.label.trim() : undefined,
      dashed: e.dashed === true,
      status:
        typeof e.status === "string" &&
        ["added", "removed", "changed", "moved", "unchanged"].includes(e.status)
          ? (e.status as DeltaStatus)
          : undefined,
    });
  }

  return {
    type,
    title: typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : "Interactive Diagram",
    subtitle: typeof rec.subtitle === "string" ? rec.subtitle.trim() : undefined,
    nodes,
    edges,
  };
}

/** Multi-hop reach on a typed diagram (`upstream` | `downstream` | `both`). */
export function diagramReach(
  diagram: DiagramIr,
  originId: string,
  direction: "both" | "upstream" | "downstream" = "both",
): { nodeIds: Set<string>; edgeIndices: Set<number> } {
  const nodeIds = new Set<string>([originId]);
  const edgeIndices = new Set<number>();
  const queue = [originId];
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    diagram.edges.forEach((e, idx) => {
      if ((direction === "downstream" || direction === "both") && e.from === cur) {
        edgeIndices.add(idx);
        if (!nodeIds.has(e.to)) {
          nodeIds.add(e.to);
          queue.push(e.to);
        }
      }
      if ((direction === "upstream" || direction === "both") && e.to === cur) {
        edgeIndices.add(idx);
        if (!nodeIds.has(e.from)) {
          nodeIds.add(e.from);
          queue.push(e.from);
        }
      }
    });
  }
  return { nodeIds, edgeIndices };
}

/** Directed-first shortest path between two diagram nodes. */
export function diagramRoute(
  diagram: DiagramIr,
  sourceId: string,
  targetId: string,
): { nodeIds: string[]; edgeIndices: Set<number>; directed: boolean } | null {
  if (sourceId === targetId) {
    return { nodeIds: [sourceId], edgeIndices: new Set(), directed: true };
  }
  const run = (directed: boolean): string[] | null => {
    const parent = new Map<string, string | null>([[sourceId, null]]);
    const queue = [sourceId];
    for (let head = 0; head < queue.length; head++) {
      const cur = queue[head];
      for (const e of diagram.edges) {
        const nxt = e.from === cur ? e.to : !directed && e.to === cur ? e.from : null;
        if (!nxt || parent.has(nxt)) continue;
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
  let nodeIds = run(true);
  if (!nodeIds) {
    directed = false;
    nodeIds = run(false);
  }
  if (!nodeIds) return null;
  const edgeIndices = new Set<number>();
  for (let i = 0; i + 1 < nodeIds.length; i++) {
    const a = nodeIds[i];
    const b = nodeIds[i + 1];
    diagram.edges.forEach((e, idx) => {
      if ((e.from === a && e.to === b) || (!directed && e.from === b && e.to === a)) {
        edgeIndices.add(idx);
      }
    });
  }
  return { nodeIds, edgeIndices, directed };
}

/** Compute deterministic, collision-free coordinates for any of the 10 diagram types. */
export function layoutDiagramIr(diagram: DiagramIr): DiagramLayout {
  const nodes: PositionedDiagramNode[] = [];
  const byId = new Map<string, PositionedDiagramNode>();
  const groups: DiagramLayout["groups"] = [];

  if (diagram.type === "waterfall") {
    const maxEnd = Math.max(
      1,
      ...diagram.nodes.map((n, i) => (n.startMs ?? i * 20) + (n.durationMs ?? 30)),
    );
    const barW = 540;
    const leftPad = 210;
    const rowH = 44;
    diagram.nodes.forEach((n, idx) => {
      const start = n.startMs ?? idx * 15;
      const dur = Math.max(5, n.durationMs ?? 25);
      const x = leftPad + (start / maxEnd) * barW;
      const w = Math.max(56, (dur / maxEnd) * barW);
      const y = 36 + idx * rowH;
      const pn: PositionedDiagramNode = { ...n, x, y, w, h: 30, layer: idx };
      nodes.push(pn);
      byId.set(pn.id, pn);
    });
    return {
      width: leftPad + barW + 60,
      height: Math.max(220, 64 + diagram.nodes.length * rowH),
      nodes,
      byId,
      groups,
    };
  }

  if (diagram.type === "timeline") {
    const stepX = 185;
    const midY = 145;
    diagram.nodes.forEach((n, idx) => {
      const above = idx % 2 === 0;
      const pn: PositionedDiagramNode = {
        ...n,
        x: 42 + idx * stepX,
        y: above ? midY - 96 : midY + 26,
        w: 158,
        h: 60,
        layer: idx,
      };
      nodes.push(pn);
      byId.set(pn.id, pn);
    });
    return {
      width: Math.max(620, 84 + diagram.nodes.length * stepX),
      height: 280,
      nodes,
      byId,
      groups,
    };
  }

  if (diagram.type === "sequence") {
    const colGap = 190;
    diagram.nodes.forEach((n, idx) => {
      const pn: PositionedDiagramNode = {
        ...n,
        x: 40 + idx * colGap,
        y: 28,
        w: 150,
        h: 46,
        layer: idx,
      };
      nodes.push(pn);
      byId.set(pn.id, pn);
    });
    return {
      width: Math.max(600, 80 + diagram.nodes.length * colGap),
      height: Math.max(240, 120 + diagram.edges.length * 46),
      nodes,
      byId,
      groups,
    };
  }

  // Layered DAG layout for architecture, workflow, dataflow, lifecycle, erd, class, tree
  const inDeg = new Map<string, number>(diagram.nodes.map((n) => [n.id, 0]));
  const out = new Map<string, string[]>(diagram.nodes.map((n) => [n.id, []]));
  for (const e of diagram.edges) {
    out.get(e.from)?.push(e.to);
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
  }

  const rank = new Map<string, number>();
  const queue: string[] = [];
  for (const n of diagram.nodes) {
    if ((inDeg.get(n.id) ?? 0) === 0) {
      rank.set(n.id, 0);
      queue.push(n.id);
    }
  }
  if (queue.length === 0 && diagram.nodes[0]) {
    rank.set(diagram.nodes[0].id, 0);
    queue.push(diagram.nodes[0].id);
  }
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    const r = rank.get(cur) ?? 0;
    for (const nxt of out.get(cur) ?? []) {
      const cand = Math.min(diagram.nodes.length - 1, r + 1);
      if (!rank.has(nxt)) {
        rank.set(nxt, cand);
        queue.push(nxt);
      }
    }
  }
  for (const n of diagram.nodes) {
    if (!rank.has(n.id)) rank.set(n.id, 0);
  }

  const columns = new Map<number, DiagramNode[]>();
  for (const n of diagram.nodes) {
    const r = rank.get(n.id) ?? 0;
    const list = columns.get(r);
    if (list) list.push(n);
    else columns.set(r, [n]);
  }

  const horizontal = diagram.type !== "tree";
  const orderedRanks = [...columns.keys()].sort((a, b) => a - b);
  const cardW = diagram.type === "erd" || diagram.type === "class" ? 196 : 168;
  const colGap = 76;
  const rowGap = 32;
  let maxW = 640;
  let maxH = 260;

  orderedRanks.forEach((r, cIdx) => {
    const col = columns.get(r)!;
    let cursor = 36;
    col.forEach((n, rIdx) => {
      const extraH = n.fields && n.fields.length > 0 ? Math.min(6, n.fields.length) * 16 + 14 : 0;
      const cardH = (n.detail ? 62 : 48) + extraH;
      const x = horizontal ? 36 + cIdx * (cardW + colGap) : 36 + rIdx * (cardW + 36);
      const y = horizontal ? cursor : 36 + cIdx * 124;
      cursor += cardH + rowGap;
      const pn: PositionedDiagramNode = { ...n, x, y, w: cardW, h: cardH, layer: r };
      nodes.push(pn);
      byId.set(pn.id, pn);
      maxW = Math.max(maxW, x + cardW + 44);
      maxH = Math.max(maxH, y + cardH + 44);
    });
  });

  // Compute group bounding boxes when nodes share `group`
  const byGroup = new Map<string, PositionedDiagramNode[]>();
  for (const pn of nodes) {
    if (!pn.group) continue;
    const list = byGroup.get(pn.group);
    if (list) list.push(pn);
    else byGroup.set(pn.group, [pn]);
  }
  for (const [name, members] of byGroup) {
    const minX = Math.min(...members.map((m) => m.x)) - 14;
    const minY = Math.min(...members.map((m) => m.y)) - 24;
    const gMaxX = Math.max(...members.map((m) => m.x + m.w)) + 14;
    const gMaxY = Math.max(...members.map((m) => m.y + m.h)) + 14;
    groups.push({ name, x: minX, y: minY, w: gMaxX - minX, h: gMaxY - minY });
  }

  return { width: maxW, height: maxH, nodes, byId, groups };
}

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Export a clean standalone SVG string of any typed `DiagramIr`. */
export function renderDiagramSvg(diagram: DiagramIr): string {
  const layout = layoutDiagramIr(diagram);
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${layout.width} ${layout.height}" width="${layout.width}" height="${layout.height}" style="background:#16171a;font-family:system-ui,-apple-system,sans-serif">`,
    `<defs><marker id="arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 1 L10 5 L0 9 z" fill="#9aa0ad"/></marker></defs>`,
  ];
  for (const g of layout.groups) {
    parts.push(
      `<rect x="${g.x}" y="${g.y}" width="${g.w}" height="${g.h}" rx="10" fill="rgba(255,255,255,0.03)" stroke="rgba(255,255,255,0.12)" stroke-dasharray="4 4"/>`,
      `<text x="${g.x + 10}" y="${g.y + 15}" fill="#9aa0ad" font-size="10.5" font-weight="600">${esc(g.name)}</text>`,
    );
  }
  for (const e of diagram.edges) {
    const a = layout.byId.get(e.from);
    const b = layout.byId.get(e.to);
    if (!a || !b) continue;
    const x1 = a.x + a.w;
    const y1 = a.y + a.h / 2;
    const x2 = b.x;
    const y2 = b.y + b.h / 2;
    const mx = (x1 + x2) / 2;
    parts.push(
      `<path d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}" fill="none" stroke="#9aa0ad" stroke-width="1.5" ${e.dashed ? 'stroke-dasharray="5 4"' : ""} marker-end="url(#arr)"/>`,
    );
    if (e.label) {
      parts.push(
        `<text x="${mx}" y="${(y1 + y2) / 2 - 5}" text-anchor="middle" fill="#cbd5e1" font-size="10">${esc(e.label)}</text>`,
      );
    }
  }
  for (const n of layout.nodes) {
    const c = diagramRoleColor(n.role, n.status);
    parts.push(
      `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="9" fill="#1f2126" stroke="${c}" stroke-width="1.6"/>`,
      `<text x="${n.x + 12}" y="${n.y + 22}" fill="#eceef2" font-size="12" font-weight="600">${esc(n.label.slice(0, 26))}</text>`,
    );
    if (n.detail) {
      parts.push(
        `<text x="${n.x + 12}" y="${n.y + 40}" fill="#9aa0ad" font-size="10">${esc(n.detail.slice(0, 30))}</text>`,
      );
    }
  }
  parts.push("</svg>");
  return parts.join("");
}

/** Extract all fenced ```diagram blocks from a Markdown note body. */
export function extractDiagramBlocks(markdown: string): { index: number; diagram: DiagramIr }[] {
  const out: { index: number; diagram: DiagramIr }[] = [];
  const re = /```(?:diagram|archify)\s*\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = re.exec(markdown))) {
    const parsed = parseDiagramIr(match[1]);
    if (parsed) out.push({ index: idx, diagram: parsed });
    idx++;
  }
  return out;
}
