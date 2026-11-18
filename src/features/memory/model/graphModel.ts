// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { MemoryGraph, MemoryGraphNode } from "./memoryEngine";

/**
 * The display model of the memory graph, ported from the Incord dashboard so
 * both apps count the same things. Each project is a closed universe: a shared
 * Tag/File/Folder is split per space so nothing bridges projects, folder
 * `Contains` chains inherit their children's spaces, and each kind is capped
 * per space so a big space cannot hide a small one.
 */
export interface ModelNode {
  id: string;
  kind: string;
  title: string;
  /** The space this node belongs to, or "(shared)" when it has none. */
  proj: string;
  /** The space's kind as the engine stamps it (project, user, company…). */
  skind?: string;
  deg: number;
  ts?: number;
}

export interface ModelEdge {
  from: string;
  to: string;
}

export interface GraphModel {
  nodes: ModelNode[];
  edges: ModelEdge[];
}

export interface SpaceSummary {
  name: string;
  /** Nodes in the space before the per-space cap. */
  count: number;
  kind?: string;
}

type SourceNode = MemoryGraphNode & { space_id?: string; proj?: string };

interface SpaceSplit {
  nodes: Map<string, SourceNode>;
  edges: ModelEdge[];
  spaceOf: Map<string, string>;
  deg: Map<string, number>;
}

// Scaffolding, output and backup folders, never hand-written source. Language
// source dirs (src, lib, app, crates…) are deliberately absent; the empty-folder
// rule below is the real safety net.
const JUNK_FOLDERS = new Set([
  "deploy", "dist", "build", "target", "node_modules", "vendor", "backup", "backups",
  "coverage", "out", "obj", "bin", "artifacts", "cache", "tmp", "temp", "logs", "__pycache__",
  "script", "scripts", ".git", ".idea", ".vscode",
]);

function leafName(title: string): string {
  return title.split(/[/\\]/).filter(Boolean).pop() || title;
}

function isJunkFolder(title: string): boolean {
  const leaf = leafName(title).toLowerCase();
  return leaf.startsWith(".") || JUNK_FOLDERS.has(leaf) || leaf.includes("test");
}

// Database files are data stores, not source.
const DB_EXTS = /\.(redb|db|db3|sqlite|sqlite3|mmdb|mdb|sql|dump|bak|ldb|rdb)$/i;

function isDatabaseFile(title: string): boolean {
  return DB_EXTS.test(leafName(title).trim());
}

/** Folder ids to hide (junk, or no file anywhere beneath) plus database files. */
export function prunedFolderIds(
  nodes: { id: string; kind: string; title: string }[],
  edges: ModelEdge[],
): Set<string> {
  const kindById = new Map(nodes.map((n) => [n.id, n.kind]));
  const childrenOf = new Map<string, string[]>();
  for (const e of edges) {
    const list = childrenOf.get(e.from);
    if (list) list.push(e.to);
    else childrenOf.set(e.from, [e.to]);
  }
  const memo = new Map<string, boolean>();
  const hasFile = (id: string, seen: Set<string>): boolean => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    if (seen.has(id)) return false;
    seen.add(id);
    let live = false;
    for (const child of childrenOf.get(id) ?? []) {
      const kind = kindById.get(child);
      if (kind === "File" || (kind === "Folder" && hasFile(child, seen))) {
        live = true;
        break;
      }
    }
    memo.set(id, live);
    return live;
  };
  return new Set(
    nodes
      .filter(
        (n) =>
          (n.kind === "Folder" &&
            (isJunkFolder(n.title) || !hasFile(n.id, new Set()))) ||
          (n.kind === "File" && isDatabaseFile(n.title)),
      )
      .map((n) => n.id),
  );
}

/** Every node placed in its space(s), shared nodes split per space. */
function splitBySpace(graph: MemoryGraph): SpaceSplit {
  const all = graph.nodes as SourceNode[];
  const nodeById = new Map(all.map((n) => [n.id, n]));

  const splitId = (id: string, space: string) => `${id}@@${space}`;
  const spaceOf = new Map<string, string>();
  const nodes = new Map<string, SourceNode>();
  const edges: ModelEdge[] = [];
  const spacesOf = new Map<string, Set<string>>();
  const addSpace = (id: string, space: string) => {
    const set = spacesOf.get(id);
    if (set) set.add(space);
    else spacesOf.set(id, new Set([space]));
  };

  // Nodes the engine already placed in a space.
  for (const n of all) {
    const space = n.space || n.space_id || n.proj;
    if (!space) continue;
    if (n.kind === "Conversation") {
      nodes.set(n.id, n);
      spaceOf.set(n.id, space);
    } else {
      const oid = splitId(n.id, space);
      nodes.set(oid, { ...n, id: oid });
      spaceOf.set(oid, space);
      addSpace(n.id, space);
    }
  }

  // A conversation edge attributes its other end to the conversation's space.
  for (const e of graph.edges) {
    const a = nodeById.get(e.from);
    const b = nodeById.get(e.to);
    let conv: SourceNode | undefined;
    let other: SourceNode | undefined;
    if (a?.kind === "Conversation") {
      conv = a;
      other = b;
    } else if (b?.kind === "Conversation") {
      conv = b;
      other = a;
    } else continue;
    const space = conv.space;
    if (!space || !other || other.kind === "Conversation") continue;
    const oid = splitId(other.id, space);
    if (!nodes.has(oid)) {
      nodes.set(oid, { ...other, id: oid });
      spaceOf.set(oid, space);
    }
    addSpace(other.id, space);
    edges.push({ from: conv.id, to: oid });
  }

  // Folder chains inherit every space their children live in, bottom-up.
  const chainEdges = graph.edges.filter(
    (e) => nodeById.get(e.from)?.kind === "Folder",
  );
  const seenChain = new Set<string>();
  for (let pass = 0; pass < 10; pass++) {
    let grew = false;
    for (const e of chainEdges) {
      const parent = nodeById.get(e.from);
      const childSpaces = spacesOf.get(e.to);
      if (!parent || !childSpaces) continue;
      for (const space of [...childSpaces]) {
        const cid = splitId(e.to, space);
        if (!nodes.has(cid)) continue;
        const pid = splitId(e.from, space);
        if (!nodes.has(pid)) {
          nodes.set(pid, { ...parent, id: pid });
          spaceOf.set(pid, space);
          addSpace(e.from, space);
          grew = true;
        }
        const key = `${pid}>${cid}`;
        if (!seenChain.has(key)) {
          seenChain.add(key);
          edges.push({ from: pid, to: cid });
        }
      }
    }
    if (!grew) break;
  }

  const deg = new Map<string, number>();
  for (const e of edges) {
    deg.set(e.from, (deg.get(e.from) ?? 0) + 1);
    deg.set(e.to, (deg.get(e.to) ?? 0) + 1);
  }
  return { nodes, edges, spaceOf, deg };
}

function groupBySpace(split: SpaceSplit): Map<string, SourceNode[]> {
  const bySpace = new Map<string, SourceNode[]>();
  for (const n of split.nodes.values()) {
    const space = split.spaceOf.get(n.id);
    if (!space) continue;
    const list = bySpace.get(space);
    if (list) list.push(n);
    else bySpace.set(space, [n]);
  }
  return bySpace;
}

const PER_SPACE_CAP: Record<string, number> = {
  Conversation: 30,
  Folder: 40,
  File: 45,
  Tag: 12,
};

/** Best-connected first, capped per kind, so a big space cannot drown a small one. */
function capSpace(list: SourceNode[], deg: Map<string, number>): SourceNode[] {
  const byDegree = (a: SourceNode, b: SourceNode) =>
    (deg.get(b.id) ?? 0) - (deg.get(a.id) ?? 0);
  const kept: SourceNode[] = [];
  for (const [kind, cap] of Object.entries(PER_SPACE_CAP)) {
    kept.push(...list.filter((n) => n.kind === kind).sort(byDegree).slice(0, cap));
  }
  return kept;
}

function toModel(kept: SourceNode[], split: SpaceSplit): GraphModel {
  const keep = new Set(kept.map((n) => n.id));
  const edges0 = split.edges.filter((e) => keep.has(e.from) && keep.has(e.to));
  const nodes0: ModelNode[] = kept.map((n) => ({
    id: n.id,
    kind: n.kind,
    title: (n.title || n.id).split("\n")[0].split("@@")[0],
    proj: split.spaceOf.get(n.id) ?? "(shared)",
    skind: n.space_kind || undefined,
    deg: split.deg.get(n.id) ?? 0,
    ts: n.ts,
  }));
  const dropped = prunedFolderIds(nodes0, edges0);
  return {
    nodes: nodes0.filter((n) => !dropped.has(n.id)),
    edges: edges0.filter((e) => !dropped.has(e.from) && !dropped.has(e.to)),
  };
}

/** The whole graph, every space capped. What the Overview page counts. */
export function buildGraphModel(graph: MemoryGraph): GraphModel {
  const split = splitBySpace(graph);
  const kept: SourceNode[] = [];
  for (const list of groupBySpace(split).values()) {
    kept.push(...capSpace(list, split.deg));
  }
  return toModel(kept, split);
}

/**
 * One space at a time, for the Graph page: laying out every space at once is
 * well over a thousand nodes in one force simulation. Returns every space for
 * the picker (largest first) and the model of `wanted`, or of the largest
 * space when `wanted` is absent.
 */
export function spaceGraph(
  graph: MemoryGraph,
  wanted?: string,
): { spaces: SpaceSummary[]; active: string; model: GraphModel } {
  const split = splitBySpace(graph);
  const bySpace = groupBySpace(split);
  const spaces = [...bySpace.entries()]
    .map(([name, list]) => ({
      name,
      count: list.length,
      kind: list.map((n) => n.space_kind).find(Boolean) || undefined,
    }))
    .sort((a, b) => b.count - a.count);
  const active = wanted && bySpace.has(wanted) ? wanted : (spaces[0]?.name ?? "");
  const list = bySpace.get(active) ?? [];
  return { spaces, active, model: toModel(capSpace(list, split.deg), split) };
}

/** Human label for a space key: strip the `X--` drive encoding, `-` → `/`. */
export function prettySpace(space?: string): string {
  return !space || space === "(shared)"
    ? "shared"
    : space.replace(/^[A-Za-z]--/, "").replace(/-/g, "/");
}
