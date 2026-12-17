// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Archify-style Interactive Software Diagram Component (10 Modes + PR Delta + Reach/Route)
 *
 * Renders a typed `DiagramIr` as a crisp interactive SVG with node search, upstream/downstream
 * reach, directed route highlighting, PR Delta filtering, source citation badges, and SVG export.
 */

import { useMemo, useState } from "react";
import { Search, Share, Sparkles, X } from "../../../shared/ui/icons";
import {
  diagramReach,
  diagramRoleColor,
  diagramRoute,
  layoutDiagramIr,
  renderDiagramSvg,
  type DiagramIr,
} from "../model/diagramIr";

export function InteractiveDiagram({
  diagram,
  externalHighlightIds,
}: {
  diagram: DiagramIr;
  /** Optional node ids highlighted by an accompanying Explainer step. */
  externalHighlightIds?: readonly string[];
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reachDir, setReachDir] = useState<"both" | "upstream" | "downstream">("both");
  const [routeMode, setRouteMode] = useState(false);
  const [routeSource, setRouteSource] = useState<string | null>(null);
  const [routeTarget, setRouteTarget] = useState<string | null>(null);
  const [deltaOnly, setDeltaOnly] = useState(false);
  const [query, setQuery] = useState("");

  const hasDelta = useMemo(
    () =>
      diagram.nodes.some((n) => n.status && n.status !== "unchanged") ||
      diagram.edges.some((e) => e.status && e.status !== "unchanged"),
    [diagram],
  );

  const layout = useMemo(() => layoutDiagramIr(diagram), [diagram]);

  const route = useMemo(
    () => (routeSource && routeTarget ? diagramRoute(diagram, routeSource, routeTarget) : null),
    [diagram, routeSource, routeTarget],
  );

  const { litNodes, litEdges } = useMemo(() => {
    if (route) {
      return { litNodes: new Set(route.nodeIds), litEdges: route.edgeIndices };
    }
    if (externalHighlightIds && externalHighlightIds.length > 0) {
      const set = new Set(externalHighlightIds);
      const edges = new Set<number>();
      diagram.edges.forEach((e, idx) => {
        if (set.has(e.from) || set.has(e.to)) edges.add(idx);
      });
      return { litNodes: set, litEdges: edges };
    }
    if (selectedId) {
      const r = diagramReach(diagram, selectedId, reachDir);
      return { litNodes: r.nodeIds, litEdges: r.edgeIndices };
    }
    if (query.trim()) {
      const q = query.trim().toLowerCase();
      const hits = new Set(
        diagram.nodes
          .filter(
            (n) =>
              n.label.toLowerCase().includes(q) ||
              n.id.toLowerCase().includes(q) ||
              (n.detail ?? "").toLowerCase().includes(q),
          )
          .map((n) => n.id),
      );
      return { litNodes: hits, litEdges: new Set<number>() };
    }
    if (deltaOnly && hasDelta) {
      const hits = new Set(
        diagram.nodes.filter((n) => n.status && n.status !== "unchanged").map((n) => n.id),
      );
      const edges = new Set<number>();
      diagram.edges.forEach((e, idx) => {
        if (e.status && e.status !== "unchanged") {
          edges.add(idx);
          hits.add(e.from);
          hits.add(e.to);
        }
      });
      return { litNodes: hits, litEdges: edges };
    }
    return { litNodes: null as Set<string> | null, litEdges: null as Set<number> | null };
  }, [diagram, route, externalHighlightIds, selectedId, reachDir, query, deltaOnly, hasDelta]);

  const onClickNode = (id: string) => {
    if (routeMode) {
      if (!routeSource || (routeSource && routeTarget)) {
        setRouteSource(id);
        setRouteTarget(null);
      } else if (id !== routeSource) {
        setRouteTarget(id);
      }
      return;
    }
    setSelectedId((prev) => (prev === id ? null : id));
  };

  const exportSvg = () => {
    const svg = renderDiagramSvg(diagram);
    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${diagram.title.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "diagram"}.svg`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const selectedNode = selectedId ? layout.byId.get(selectedId) : null;
  const filtering = litNodes !== null;

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-stroke bg-content/[0.025]">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-stroke/80 px-3 py-2 text-[11.5px]">
        <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-accent">
          {diagram.type}
        </span>
        <span className="font-semibold text-content">{diagram.title}</span>

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-1 rounded-md border border-stroke bg-background-base/60 px-2 py-0.5">
            <Search className="size-3 text-content/45" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find node…"
              className="w-24 bg-transparent text-[11px] text-content outline-none placeholder:text-content/35"
            />
            {query ? (
              <button type="button" onClick={() => setQuery("")} className="text-content/45 hover:text-content">
                <X className="size-3" />
              </button>
            ) : null}
          </div>

          {selectedId ? (
            <div className="inline-flex rounded-md border border-stroke p-0.5 text-[10.5px]">
              {(["both", "upstream", "downstream"] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setReachDir(d)}
                  className={`rounded px-1.5 py-0.5 capitalize ${
                    reachDir === d ? "bg-accent/20 text-content" : "text-content/50 hover:text-content"
                  }`}
                >
                  {d}
                </button>
              ))}
            </div>
          ) : null}

          <button
            type="button"
            onClick={() => {
              setRouteMode((v) => {
                if (v) {
                  setRouteSource(null);
                  setRouteTarget(null);
                }
                return !v;
              });
            }}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] ${
              routeMode || route
                ? "border-amber-400/60 bg-amber-400/15 text-amber-300"
                : "border-stroke text-content/65 hover:text-content"
            }`}
          >
            <Sparkles className="size-3" />
            Route
          </button>

          {hasDelta ? (
            <button
              type="button"
              onClick={() => setDeltaOnly((v) => !v)}
              className={`rounded-md border px-2 py-0.5 text-[11px] ${
                deltaOnly
                  ? "border-emerald-400/60 bg-emerald-400/15 text-emerald-300"
                  : "border-stroke text-content/65 hover:text-content"
              }`}
            >
              PR Delta
            </button>
          ) : null}

          <button
            type="button"
            onClick={exportSvg}
            title="Export SVG"
            className="inline-flex items-center gap-1 rounded-md border border-stroke px-2 py-0.5 text-[11px] text-content/65 hover:text-content"
          >
            <Share className="size-3" />
            SVG
          </button>
        </div>
      </div>

      {/* Route guidance strip */}
      {routeMode || route ? (
        <div className="flex items-center justify-between border-b border-stroke/60 bg-amber-400/10 px-3 py-1 text-[11px] text-amber-200">
          <span>
            {!routeSource
              ? "Click a source node to trace a path."
              : !routeTarget
                ? `Source: ${layout.byId.get(routeSource)?.label ?? routeSource} — now click target node.`
                : route
                  ? `${route.nodeIds.length - 1} hop(s) (${route.directed ? "directed" : "connected"}): ${route.nodeIds.map((id) => layout.byId.get(id)?.label ?? id).join(" → ")}`
                  : "No path connects those two nodes."}
          </span>
          <button
            type="button"
            onClick={() => {
              setRouteMode(false);
              setRouteSource(null);
              setRouteTarget(null);
            }}
            className="text-amber-200/70 hover:text-amber-100"
          >
            Clear
          </button>
        </div>
      ) : null}

      {/* Interactive SVG Canvas */}
      <div className="overflow-x-auto p-3">
        <svg
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          className="mx-auto block h-auto max-h-[460px] w-full min-w-[480px] select-none"
        >
          <defs>
            <marker
              id="wm-diag-arr"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M0 1 L10 5 L0 9 z" fill="currentColor" className="text-content/45" />
            </marker>
            <marker
              id="wm-diag-arr-lit"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M0 1 L10 5 L0 9 z" fill="#d97757" />
            </marker>
          </defs>

          {/* Group containers */}
          {layout.groups.map((g) => (
            <g key={g.name}>
              <rect
                x={g.x}
                y={g.y}
                width={g.w}
                height={g.h}
                rx={10}
                fill="rgba(128,128,128,0.04)"
                stroke="rgba(160,165,180,0.22)"
                strokeDasharray="4 4"
              />
              <text x={g.x + 10} y={g.y + 15} className="fill-content/50 text-[10px] font-semibold">
                {g.name}
              </text>
            </g>
          ))}

          {/* Timeline axis */}
          {diagram.type === "timeline" ? (
            <line
              x1={24}
              y1={145}
              x2={layout.width - 24}
              y2={145}
              stroke="rgba(160,165,180,0.35)"
              strokeWidth={2}
            />
          ) : null}

          {/* Sequence lifelines */}
          {diagram.type === "sequence"
            ? layout.nodes.map((n) => (
                <line
                  key={`life-${n.id}`}
                  x1={n.x + n.w / 2}
                  y1={n.y + n.h}
                  x2={n.x + n.w / 2}
                  y2={layout.height - 20}
                  stroke="rgba(160,165,180,0.25)"
                  strokeDasharray="5 5"
                />
              ))
            : null}

          {/* Edges */}
          {diagram.edges.map((e, idx) => {
            const a = layout.byId.get(e.from);
            const b = layout.byId.get(e.to);
            if (!a || !b) return null;
            const isLit = Boolean(litEdges?.has(idx));
            const dimmed = filtering && !isLit;
            const stroke =
              e.status === "added"
                ? "#22c55e"
                : e.status === "removed"
                  ? "#ef4444"
                  : isLit
                    ? route
                      ? "#fbbf24"
                      : "#d97757"
                    : "rgba(160,165,180,0.42)";

            if (diagram.type === "sequence") {
              const y = 96 + idx * 44;
              const x1 = a.x + a.w / 2;
              const x2 = b.x + b.w / 2;
              return (
                <g key={`e-${idx}`} opacity={dimmed ? 0.16 : 1}>
                  <line
                    x1={x1}
                    y1={y}
                    x2={x2}
                    y2={y}
                    stroke={stroke}
                    strokeWidth={isLit ? 2.2 : 1.4}
                    strokeDasharray={e.dashed ? "5 4" : undefined}
                    markerEnd={isLit ? "url(#wm-diag-arr-lit)" : "url(#wm-diag-arr)"}
                  />
                  {e.label ? (
                    <text
                      x={(x1 + x2) / 2}
                      y={y - 6}
                      textAnchor="middle"
                      className="fill-content/75 text-[10.5px]"
                    >
                      {e.label}
                    </text>
                  ) : null}
                </g>
              );
            }

            const x1 = a.x + a.w;
            const y1 = a.y + a.h / 2;
            const x2 = b.x;
            const y2 = b.y + b.h / 2;
            const mx = (x1 + x2) / 2;
            return (
              <g key={`e-${idx}`} opacity={dimmed ? 0.14 : 1}>
                <path
                  d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={isLit ? 2.3 : 1.4}
                  strokeDasharray={e.dashed ? "5 4" : undefined}
                  markerEnd={isLit ? "url(#wm-diag-arr-lit)" : "url(#wm-diag-arr)"}
                />
                {e.label ? (
                  <text
                    x={mx}
                    y={(y1 + y2) / 2 - 5}
                    textAnchor="middle"
                    className="fill-content/70 text-[10px]"
                  >
                    {e.label}
                  </text>
                ) : null}
              </g>
            );
          })}

          {/* Nodes */}
          {layout.nodes.map((n) => {
            const color = diagramRoleColor(n.role, n.status);
            const isLit = !filtering || Boolean(litNodes?.has(n.id));
            const isSelected = n.id === selectedId || n.id === routeSource || n.id === routeTarget;
            return (
              <g
                key={n.id}
                onClick={() => onClickNode(n.id)}
                opacity={isLit ? 1 : 0.2}
                style={{ cursor: "pointer" }}
              >
                {diagram.type === "waterfall" ? (
                  <text x={16} y={n.y + 19} className="fill-content/80 text-[11px] font-medium">
                    {n.label.slice(0, 26)}
                  </text>
                ) : null}
                <rect
                  x={n.x}
                  y={n.y}
                  width={n.w}
                  height={n.h}
                  rx={8}
                  fill="rgba(36, 38, 44, 0.9)"
                  stroke={isSelected ? "#fbbf24" : color}
                  strokeWidth={isSelected ? 2.4 : 1.5}
                />
                <text
                  x={n.x + 11}
                  y={n.y + 20}
                  fill="#eceef2"
                  fontSize="12"
                  fontWeight="600"
                >
                  {diagram.type === "waterfall"
                    ? `${n.durationMs ?? 0} ms`
                    : n.label.slice(0, 24)}
                </text>
                {n.detail && diagram.type !== "waterfall" ? (
                  <text x={n.x + 11} y={n.y + 37} fill="#9aa0ad" fontSize="10">
                    {n.detail.slice(0, 28)}
                  </text>
                ) : null}
                {n.fields && n.fields.length > 0
                  ? n.fields.slice(0, 5).map((f, fi) => (
                      <text
                        key={fi}
                        x={n.x + 11}
                        y={n.y + (n.detail ? 55 : 40) + fi * 15}
                        fill="#cbd5e1"
                        fontSize="10"
                      >
                        {f.slice(0, 28)}
                      </text>
                    ))
                  : null}
                {n.issues ? (
                  <g>
                    <circle cx={n.x + n.w - 4} cy={n.y + 4} r={9} fill="#ef4444" />
                    <text
                      x={n.x + n.w - 4}
                      y={n.y + 7.5}
                      textAnchor="middle"
                      fill="#fff"
                      fontSize="9.5"
                      fontWeight="700"
                    >
                      {n.issues}
                    </text>
                  </g>
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>

      {/* Focused Node Inspector Footer */}
      {selectedNode ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stroke/70 bg-content/[0.03] px-3 py-2 text-[11.5px]">
          <div className="min-w-0">
            <span className="font-semibold text-content">{selectedNode.label}</span>
            {selectedNode.role ? (
              <span className="ml-2 rounded bg-content/10 px-1.5 py-0.5 text-[10px] uppercase text-content/65">
                {selectedNode.role}
              </span>
            ) : null}
            {selectedNode.detail ? (
              <span className="ml-2 text-content/60">{selectedNode.detail}</span>
            ) : null}
          </div>
          {selectedNode.source ? (
            <button
              type="button"
              onClick={() => void navigator.clipboard?.writeText(selectedNode.source!)}
              className="rounded border border-stroke px-2 py-0.5 font-mono text-[10.5px] text-accent hover:bg-accent/10"
            >
              SRC: {selectedNode.source}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
