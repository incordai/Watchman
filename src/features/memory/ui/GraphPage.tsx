// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: Archify-grade Interactive Memory & Architecture Graph Page
 *
 * Renders Watchman's Memory Graph with:
 *   - 4 layouts: Radial Star Map, Layered Hierarchy, 3D Layer-Trunk Atlas (Three.js), and Force
 *   - Pinned focus + multi-hop Upstream/Downstream Reach + Directed Route Tracer (A -> B)
 *   - Interactive Semantic Kind Lens + Recency window filter + Fuzzy Node Search (/)
 *   - Archify Diagnosis overlay: Tarjan cycle detection, coupling hotspots, and live code-audit findings
 *   - Radar Minimap (M) + 1-click PNG Share Card & standalone interactive HTML export
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Copy,
  Globe,
  LoaderCircle,
  Maximize2,
  Minus,
  Plus,
  Search,
  Share,
  Shield,
  Sparkles,
  X,
} from "../../../shared/ui/icons";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { prettySpace, spaceGraph, type SpaceSummary } from "../model/graphModel";
import {
  analyzeGraphHealth,
  buildStandaloneGraphHtml,
  filterGraphModel,
  findShortestPath,
  searchGraphNodes,
  type GraphLayoutMode,
  type ReachDirection,
  type RecencyWindow,
  type RouteResult,
} from "../model/graphAnalytics";
import {
  fetchAuditFindingsForSpace,
  fetchConversationMessages,
  fetchMemberId,
  fetchMemoryGraph,
  fetchProjectNames,
  fetchTeamMemberEmails,
  MEMORY_ENGINE_ORIGIN,
  moveConversation,
  type ConversationMessage,
  type GraphAuditFinding,
  type MemoryGraph,
} from "../model/memoryEngine";
import { Graph3DScene } from "./Graph3DScene";
import {
  createGraphScene,
  KIND_LABELS,
  NODE_COLORS,
  type GraphDetail,
  type GraphScene,
} from "./graphScene";
import { MenuPanel, MenuSearchList } from "./menuSlot";

/** Same cap and cadence as the Incord dashboard's graph. */
const GRAPH_MAX_NODES = 5000;
const REFRESH_MS = 90_000;

const LENS_KINDS: { kind: string; label: string; color: string }[] = [
  { kind: "Conversation", label: "Conversation", color: NODE_COLORS.Conversation },
  { kind: "File", label: "File", color: NODE_COLORS.File },
  { kind: "Folder", label: "Folder", color: NODE_COLORS.Folder },
  { kind: "Tag", label: "Topic", color: NODE_COLORS.Tag },
];

const LAYOUT_MODES: { id: GraphLayoutMode; label: string; keyHint: string }[] = [
  { id: "star", label: "Star Map", keyHint: "1" },
  { id: "layered", label: "Layered", keyHint: "2" },
  { id: "atlas3d", label: "3D Atlas", keyHint: "3" },
  { id: "force", label: "Force", keyHint: "4" },
];

const RECENCY_OPTIONS: { id: RecencyWindow; label: string }[] = [
  { id: "all", label: "All" },
  { id: "24h", label: "24h" },
  { id: "7d", label: "7d" },
  { id: "30d", label: "30d" },
];

// Vaults first, then code projects, then everything else; largest first within each group.
const VAULT_KINDS = new Set(["company", "user", "agent"]);
const groupRank = (kind?: string) =>
  VAULT_KINDS.has(kind ?? "") ? 0 : kind === "project" ? 1 : 2;

function spaceOptions(spaces: SpaceSummary[]) {
  return [...spaces]
    .sort((a, b) => groupRank(a.kind) - groupRank(b.kind) || b.count - a.count)
    .map((s) => ({
      value: s.name,
      label: prettySpace(s.name),
      hint: s.count.toLocaleString(),
      keywords: `${s.name} ${s.kind ?? ""}`,
    }));
}

let rememberedSpace = "";
let rememberedLayout: GraphLayoutMode = "star";

function normalizePath(value: string): string {
  return value.replace(/\\/g, "/").toLowerCase();
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadDataUrl(dataUrl: string, filename: string) {
  const a = document.createElement("a");
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

function useMemoryGraphLoader(reload: number) {
  const [graph, setGraph] = useState<MemoryGraph | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const load = () =>
      fetchMemoryGraph(GRAPH_MAX_NODES, controller.signal)
        .then((next) => {
          setGraph(next);
          setFailed(false);
          clearError("memory:graph");
        })
        .catch((reason: unknown) => {
          if (controller.signal.aborted) return;
          setFailed(true);
          reportError("memory:graph", "Couldn't read the memory graph", {
            say: "The memory graph could not be loaded. Check that Incord is running, then try again.",
            details: `Watchman reads memory from Incord at ${MEMORY_ENGINE_ORIGIN} — is Incord running? (${reasonText(reason)})`,
          });
        });
    void load();
    const interval = window.setInterval(load, REFRESH_MS);
    return () => {
      window.clearInterval(interval);
      controller.abort();
    };
  }, [reload]);

  return { graph, failed };
}

export function GraphPage() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<GraphScene | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [space, setSpace] = useState(rememberedSpace);
  const [layout, setLayout] = useState<GraphLayoutMode>(rememberedLayout);
  const [lensKinds, setLensKinds] = useState<string[]>([]);
  const [recency, setRecency] = useState<RecencyWindow>("all");
  const [reachDirection, setReachDirection] = useState<ReachDirection>("both");
  const [showMinimap, setShowMinimap] = useState(true);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [exportOpen, setExportOpen] = useState(false);

  const [routeMode, setRouteMode] = useState(false);
  const [routeSourceId, setRouteSourceId] = useState<string | null>(null);
  const [routeTargetId, setRouteTargetId] = useState<string | null>(null);

  const [detail, setDetail] = useState<GraphDetail | null>(null);
  const [reload, setReload] = useState(0);
  const [auditFindings, setAuditFindings] = useState<GraphAuditFinding[]>([]);

  const { graph, failed } = useMemoryGraphLoader(reload);
  const view = useMemo(() => (graph ? spaceGraph(graph, space) : null), [graph, space]);

  const filteredModel = useMemo(
    () => (view ? filterGraphModel(view.model, lensKinds, recency) : null),
    [view, lensKinds, recency],
  );

  // Fetch live code-audit findings for the active space (Archify Diagnosis badge overlay).
  useEffect(() => {
    if (!view?.active) {
      setAuditFindings([]);
      return;
    }
    const controller = new AbortController();
    void fetchAuditFindingsForSpace(prettySpace(view.active), controller.signal).then((rows) => {
      if (!controller.signal.aborted) setAuditFindings(rows);
    });
    return () => controller.abort();
  }, [view?.active, reload]);

  // Map open findings onto matching File / Folder nodes in the active space.
  const { issueCounts, findingsByNodeId } = useMemo(() => {
    const counts = new Map<string, number>();
    const byNode = new Map<string, GraphAuditFinding[]>();
    if (!filteredModel || auditFindings.length === 0) {
      return { issueCounts: counts, findingsByNodeId: byNode };
    }
    for (const node of filteredModel.nodes) {
      if (node.kind !== "File" && node.kind !== "Folder") continue;
      const needle = normalizePath(node.title);
      if (!needle) continue;
      const matched = auditFindings.filter((f) => {
        const fp = normalizePath(f.file);
        return fp === needle || fp.endsWith(`/${needle}`) || (node.kind === "Folder" && fp.includes(`/${needle}/`));
      });
      if (matched.length > 0) {
        counts.set(node.id, matched.length);
        byNode.set(node.id, matched);
      }
    }
    return { issueCounts: counts, findingsByNodeId: byNode };
  }, [filteredModel, auditFindings]);

  const health = useMemo(
    () =>
      filteredModel
        ? analyzeGraphHealth(filteredModel, issueCounts)
        : analyzeGraphHealth({ nodes: [], edges: [] }),
    [filteredModel, issueCounts],
  );

  const cycleIds = useMemo(() => new Set(health.cycles.flat()), [health]);

  const route: RouteResult | null = useMemo(() => {
    if (!filteredModel || !routeSourceId || !routeTargetId) return null;
    return findShortestPath(filteredModel, routeSourceId, routeTargetId);
  }, [filteredModel, routeSourceId, routeTargetId]);

  const searchMatches = useMemo(
    () => (filteredModel ? searchGraphNodes(filteredModel.nodes, searchQuery, 12) : []),
    [filteredModel, searchQuery],
  );

  const nodeTitleById = useMemo(
    () => new Map((filteredModel?.nodes ?? []).map((n) => [n.id, n.title])),
    [filteredModel],
  );

  const handleSelectNode = useCallback(
    (next: GraphDetail | null) => {
      if (routeMode && next && !next.id.startsWith("root:")) {
        if (!routeSourceId || (routeSourceId && routeTargetId)) {
          setRouteSourceId(next.id);
          setRouteTargetId(null);
        } else if (next.id !== routeSourceId) {
          setRouteTargetId(next.id);
        }
      }
      setDetail(next);
    },
    [routeMode, routeSourceId, routeTargetId],
  );

  const handleSelectRef = useRef(handleSelectNode);
  handleSelectRef.current = handleSelectNode;

  // Mount / unmount the 2D canvas scene when in any 2D layout mode
  const is2D = layout !== "atlas3d";
  useEffect(() => {
    if (!is2D || !graph) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const scene = createGraphScene(canvas, (d) => handleSelectRef.current(d));
    sceneRef.current = scene;
    return () => {
      scene.dispose();
      sceneRef.current = null;
    };
  }, [is2D, graph !== null]);

  // Feed model into 2D scene
  useEffect(() => {
    if (!is2D || !filteredModel || !sceneRef.current) return;
    sceneRef.current.show(filteredModel, {
      layout,
      reachDirection,
      route,
      cycleIds,
      issueCounts,
      showMinimap,
    });
  }, [is2D, filteredModel]);

  // Update interactive overlays on 2D scene without rebuilding nodes unnecessarily
  useEffect(() => {
    if (!is2D || !sceneRef.current) return;
    sceneRef.current.updateOverlay({
      layout,
      reachDirection,
      route,
      cycleIds,
      issueCounts,
      showMinimap,
    });
  }, [is2D, layout, reachDirection, route, cycleIds, issueCounts, showMinimap]);

  const pickLayout = (next: GraphLayoutMode) => {
    rememberedLayout = next;
    setLayout(next);
  };

  const pickSpace = (next: string) => {
    rememberedSpace = next;
    setSpace(next);
    setDetail(null);
    setRouteSourceId(null);
    setRouteTargetId(null);
  };

  const toggleLensKind = (kind: string) => {
    setLensKinds((prev) => {
      if (prev.includes(kind)) return prev.filter((k) => k !== kind);
      if (prev.length >= 2) return [prev[1], kind];
      return [...prev, kind];
    });
  };

  const closeDetail = useCallback(() => {
    setDetail(null);
    sceneRef.current?.clearSelection();
  }, []);

  const focusNode = useCallback(
    (id: string) => {
      if (is2D) {
        sceneRef.current?.focus(id);
      } else if (filteredModel) {
        const node = filteredModel.nodes.find((n) => n.id === id);
        if (node) {
          const byId = new Map(filteredModel.nodes.map((n) => [n.id, n]));
          const neighbors: GraphDetail["neighbors"] = [];
          const seen = new Set<string>();
          for (const e of filteredModel.edges) {
            const otherId = e.from === node.id ? e.to : e.to === node.id ? e.from : null;
            if (!otherId || seen.has(otherId)) continue;
            const other = byId.get(otherId);
            if (!other) continue;
            seen.add(otherId);
            neighbors.push({
              id: other.id,
              title: other.title,
              color: NODE_COLORS[other.kind] ?? "#8a8a8a",
              kind: other.kind,
            });
          }
          setDetail({
            id: node.id,
            title: node.title,
            kind: KIND_LABELS[node.kind] ?? node.kind,
            isConversation: node.kind === "Conversation",
            color: NODE_COLORS[node.kind] ?? "#8a8a8a",
            meta: `${node.deg} links`,
            neighbors,
          });
        }
      }
      setSearchOpen(false);
    },
    [is2D, filteredModel],
  );

  // Keyboard shortcuts (Archify-inspired: /, R, M, 1-4, +, -, 0, Escape)
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      const typing =
        target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if (ev.key === "Escape") {
        setSearchOpen(false);
        setExportOpen(false);
        if (routeMode) {
          setRouteMode(false);
          setRouteSourceId(null);
          setRouteTargetId(null);
        } else if (detail) {
          closeDetail();
        }
        return;
      }
      if (typing || ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (ev.key === "/") {
        ev.preventDefault();
        setSearchOpen(true);
        window.setTimeout(() => searchInputRef.current?.focus(), 0);
      } else if (ev.key === "r" || ev.key === "R") {
        ev.preventDefault();
        setRouteMode((v) => {
          if (v) {
            setRouteSourceId(null);
            setRouteTargetId(null);
          }
          return !v;
        });
      } else if (ev.key === "m" || ev.key === "M") {
        setShowMinimap((v) => !v);
      } else if (ev.key === "1") pickLayout("star");
      else if (ev.key === "2") pickLayout("layered");
      else if (ev.key === "3") pickLayout("atlas3d");
      else if (ev.key === "4") pickLayout("force");
      else if (ev.key === "+" || ev.key === "=") sceneRef.current?.zoomBy(1.18);
      else if (ev.key === "-") sceneRef.current?.zoomBy(0.84);
      else if (ev.key === "0") sceneRef.current?.fitView();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [routeMode, detail, closeDetail]);

  const exportPngCard = () => {
    if (!sceneRef.current || !view) return;
    const spaceLabel = prettySpace(view.active);
    const routeHint = route
      ? ` · Route: ${route.nodeIds.length - 1} hops`
      : detail
        ? ` · Focus: ${detail.title.slice(0, 32)}`
        : "";
    const url = sceneRef.current.exportPngDataUrl(
      `Watchman Atlas — ${spaceLabel}`,
      `${filteredModel?.nodes.length ?? 0} nodes · ${filteredModel?.edges.length ?? 0} links · ${layout.toUpperCase()}${routeHint}`,
    );
    if (url) {
      downloadDataUrl(url, `watchman-atlas-${spaceLabel.replace(/[^a-z0-9-_]+/gi, "_")}.png`);
    }
    setExportOpen(false);
  };

  const exportInteractiveHtml = () => {
    if (!filteredModel || !view) return;
    const spaceLabel = prettySpace(view.active);
    const html = buildStandaloneGraphHtml({
      title: `Watchman Atlas — ${spaceLabel}`,
      space: spaceLabel,
      model: filteredModel,
      colorsByKind: NODE_COLORS,
      health,
    });
    downloadBlob(
      new Blob([html], { type: "text/html;charset=utf-8" }),
      `watchman-atlas-${spaceLabel.replace(/[^a-z0-9-_]+/gi, "_")}.html`,
    );
    setExportOpen(false);
  };

  const menu = (
    <MenuPanel>
      <MenuSearchList
        label="Space"
        placeholder="Search spaces…"
        value={view?.active ?? space}
        options={view ? spaceOptions(view.spaces) : []}
        onChange={pickSpace}
        status={failed ? "Not available" : "Loading spaces…"}
      />
    </MenuPanel>
  );

  const waiting = graph ? null : (
    <div className="pointer-events-none absolute inset-0 grid place-items-center px-8 text-center">
      {failed ? (
        <p className="text-[12px] text-content/45">Not available</p>
      ) : (
        <div className="flex items-center gap-2 text-[12px] text-content/45">
          <LoaderCircle className="size-4 animate-spin" />
          Reading the memory graph…
        </div>
      )}
    </div>
  );

  const diagCount = health.cycles.length + auditFindings.length;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* Archify-grade top toolbar: Layouts + Semantic Kind Lens + Recency + Probing & Export */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-stroke px-3 py-2 text-[11.5px]">
        {/* Layout Switcher */}
        <div className="inline-flex items-center rounded-lg border border-stroke bg-content/[0.03] p-0.5">
          {LAYOUT_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              title={`${m.label} (${m.keyHint})`}
              onClick={() => pickLayout(m.id)}
              className={`rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                layout === m.id
                  ? "bg-accent/18 text-content shadow-xs"
                  : "text-content/55 hover:text-content"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {/* Clickable Semantic Lens Pills */}
        <div className="flex flex-wrap items-center gap-1" title="Click 1 or 2 kinds to isolate/compare (Lens)">
          {LENS_KINDS.map((entry) => {
            const active = lensKinds.includes(entry.kind);
            const muted = lensKinds.length > 0 && !active;
            return (
              <button
                key={entry.kind}
                type="button"
                onClick={() => toggleLensKind(entry.kind)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
                  active
                    ? "border-accent/60 bg-accent/15 text-content"
                    : muted
                      ? "border-transparent text-content/35 hover:text-content/70"
                      : "border-stroke/60 text-content/65 hover:border-stroke hover:text-content"
                }`}
              >
                <span
                  className="size-[8px] rounded-full"
                  style={{ background: entry.color }}
                />
                {entry.label}
              </button>
            );
          })}
          {lensKinds.length > 0 ? (
            <button
              type="button"
              onClick={() => setLensKinds([])}
              className="rounded-full px-1.5 py-0.5 text-[10.5px] text-content/50 hover:bg-content/10 hover:text-content"
            >
              Reset
            </button>
          ) : null}
        </div>

        {/* Recency Filter */}
        <div className="inline-flex items-center rounded-lg border border-stroke/70 bg-content/[0.02] p-0.5">
          {RECENCY_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setRecency(opt.id)}
              className={`rounded-md px-2 py-0.5 text-[11px] transition-colors ${
                recency === opt.id
                  ? "bg-content/12 font-medium text-content"
                  : "text-content/45 hover:text-content"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {/* Right utility actions */}
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            title="Search nodes (/)"
            onClick={() => {
              setSearchOpen((v) => !v);
              window.setTimeout(() => searchInputRef.current?.focus(), 0);
            }}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
              searchOpen
                ? "border-accent/60 bg-accent/15 text-content"
                : "border-stroke text-content/65 hover:bg-content/5 hover:text-content"
            }`}
          >
            <Search className="size-3.5" />
            <span>Find</span>
          </button>

          <button
            type="button"
            title="Trace route between two nodes (R)"
            onClick={() => {
              setRouteMode((v) => {
                if (v) {
                  setRouteSourceId(null);
                  setRouteTargetId(null);
                } else if (detail && !detail.id.startsWith("root:")) {
                  setRouteSourceId(detail.id);
                }
                return !v;
              });
            }}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
              routeMode || route
                ? "border-amber-400/70 bg-amber-400/15 text-amber-300"
                : "border-stroke text-content/65 hover:bg-content/5 hover:text-content"
            }`}
          >
            <Sparkles className="size-3.5" />
            <span>Route</span>
          </button>

          <button
            type="button"
            title="Architecture & Graph Diagnosis (cycles, hotspots, audit issues)"
            onClick={() => setShowDiagnostics((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
              showDiagnostics
                ? "border-accent/60 bg-accent/15 text-content"
                : "border-stroke text-content/65 hover:bg-content/5 hover:text-content"
            }`}
          >
            <Shield className="size-3.5" />
            <span>Diagnosis</span>
            {diagCount > 0 ? (
              <span className="rounded-full bg-amber-500/20 px-1.5 text-[10px] font-semibold text-amber-300">
                {diagCount}
              </span>
            ) : null}
          </button>

          {is2D ? (
            <>
              <button
                type="button"
                title="Toggle Radar Minimap (M)"
                onClick={() => setShowMinimap((v) => !v)}
                className={`grid size-7 place-items-center rounded-md border transition-colors ${
                  showMinimap
                    ? "border-accent/45 bg-accent/10 text-content"
                    : "border-stroke text-content/55 hover:text-content"
                }`}
              >
                <Globe className="size-3.5" />
              </button>
              <div className="inline-flex items-center rounded-md border border-stroke">
                <button
                  type="button"
                  title="Zoom out (-)"
                  onClick={() => sceneRef.current?.zoomBy(0.84)}
                  className="grid size-7 place-items-center text-content/60 hover:bg-content/5 hover:text-content"
                >
                  <Minus className="size-3.5" />
                </button>
                <button
                  type="button"
                  title="Fit view (0)"
                  onClick={() => sceneRef.current?.fitView()}
                  className="grid size-7 place-items-center border-x border-stroke text-content/60 hover:bg-content/5 hover:text-content"
                >
                  <Maximize2 className="size-3" />
                </button>
                <button
                  type="button"
                  title="Zoom in (+)"
                  onClick={() => sceneRef.current?.zoomBy(1.18)}
                  className="grid size-7 place-items-center text-content/60 hover:bg-content/5 hover:text-content"
                >
                  <Plus className="size-3.5" />
                </button>
              </div>
            </>
          ) : null}

          <div className="relative">
            <button
              type="button"
              title="Export Share Card PNG or Standalone Interactive HTML"
              onClick={() => setExportOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md border border-stroke px-2 py-1 text-[11px] text-content/65 hover:bg-content/5 hover:text-content"
            >
              <Share className="size-3.5" />
              <span>Export</span>
            </button>
            {exportOpen ? (
              <div className="absolute right-0 top-full z-30 mt-1.5 w-48 rounded-lg border border-stroke bg-background-base/95 p-1 shadow-xl backdrop-blur-xl">
                {is2D ? (
                  <button
                    type="button"
                    onClick={exportPngCard}
                    className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[12px] text-content/85 hover:bg-content/10"
                  >
                    <span>Share Card (PNG)</span>
                    <span className="text-[10px] text-content/45">1200px</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={exportInteractiveHtml}
                  className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[12px] text-content/85 hover:bg-content/10"
                >
                  <span>Interactive Atlas</span>
                  <span className="text-[10px] text-content/45">.html</span>
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* Main Viewport */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {is2D ? (
          <canvas ref={canvasRef} className="block size-full cursor-grab" />
        ) : filteredModel ? (
          <Graph3DScene
            model={filteredModel}
            selectedId={detail?.id ?? null}
            reachDirection={reachDirection}
            route={route}
            cycleIds={cycleIds}
            issueCounts={issueCounts}
            onSelect={handleSelectNode}
          />
        ) : null}

        {waiting}
        {menu}

        {/* Floating Fuzzy Node Search Palette (/) */}
        {searchOpen ? (
          <div className="absolute left-3 top-3 z-20 w-[300px] max-w-[calc(100%-24px)] rounded-xl border border-stroke bg-background-base/92 p-2 shadow-2xl backdrop-blur-xl">
            <div className="flex items-center gap-2 rounded-lg border border-stroke bg-content/[0.04] px-2.5 py-1.5">
              <Search className="size-3.5 shrink-0 text-content/45" />
              <input
                ref={searchInputRef}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Jump to node, file, topic…"
                className="min-w-0 flex-1 bg-transparent text-[12px] text-content outline-none placeholder:text-content/40"
              />
              <button
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  setSearchOpen(false);
                }}
                className="text-content/45 hover:text-content"
              >
                <X className="size-3.5" />
              </button>
            </div>
            <div className="mt-1.5 max-h-[260px] overflow-y-auto">
              {searchMatches.length === 0 ? (
                <div className="px-2 py-3 text-center text-[11.5px] text-content/45">
                  No matching nodes
                </div>
              ) : (
                searchMatches.map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => focusNode(n.id)}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-content/80 hover:bg-content/10 hover:text-content"
                  >
                    <span
                      className="size-2 shrink-0 rounded-full"
                      style={{ background: NODE_COLORS[n.kind] ?? "#8a8a8a" }}
                    />
                    <span className="min-w-0 flex-1 truncate">{n.title}</span>
                    <span className="shrink-0 text-[10px] text-content/40">{n.deg}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        ) : null}

        {/* Active Route Tracer Banner (Archify PATH mode) */}
        {routeMode || route ? (
          <div className="absolute left-1/2 top-3 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full border border-amber-400/50 bg-background-base/92 px-3.5 py-1.5 text-[11.5px] shadow-xl backdrop-blur-xl">
            <Sparkles className="size-3.5 text-amber-400" />
            {!routeSourceId ? (
              <span className="text-content/80">Click a <b>source</b> node to start route trace</span>
            ) : !routeTargetId ? (
              <span className="text-content/80">
                From <b>{nodeTitleById.get(routeSourceId)?.slice(0, 26) ?? "node"}</b> → click a <b>target</b> node
              </span>
            ) : route ? (
              <span className="text-content/90">
                <b>{route.nodeIds.length - 1} hop{route.nodeIds.length === 2 ? "" : "s"}</b>{" "}
                ({route.directed ? "directed" : "connected"}):{" "}
                {route.nodeIds
                  .map((id) => (nodeTitleById.get(id) ?? id).split("/").pop())
                  .join(" → ")
                  .slice(0, 90)}
              </span>
            ) : (
              <span className="text-amber-300">No path found between selected nodes</span>
            )}
            <button
              type="button"
              onClick={() => {
                setRouteMode(false);
                setRouteSourceId(null);
                setRouteTargetId(null);
              }}
              className="ml-1 rounded-full p-0.5 text-content/50 hover:bg-content/10 hover:text-content"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ) : null}

        {/* Compact Status Pill (bottom-right when drawers closed) */}
        {filteredModel && !detail && !showDiagnostics ? (
          <div className="pointer-events-none absolute bottom-3 right-3 rounded-md border border-stroke bg-background-base/75 px-2.5 py-1 text-[11px] text-content/55 backdrop-blur-md">
            {filteredModel.nodes.length} nodes · {filteredModel.edges.length} links · avg deg{" "}
            {health.avgDegree.toFixed(1)}
            {health.cycles.length > 0 ? ` · ${health.cycles.length} cycles` : ""}
          </div>
        ) : null}

        {/* Diagnostics Side Drawer (Cycles, Hotspots, Code Audit Findings) */}
        {showDiagnostics && !detail ? (
          <aside className="absolute inset-y-0 right-0 z-20 w-[320px] max-w-[85%] overflow-y-auto overscroll-none border-l border-stroke bg-background-base/88 px-4 py-4 backdrop-blur-xl">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold text-content">
                <Shield className="size-4 text-accent" />
                Graph Diagnosis
              </div>
              <button
                type="button"
                aria-label="Close diagnosis"
                onClick={() => setShowDiagnostics(false)}
                className="grid size-6 place-items-center rounded-md text-content/45 hover:bg-content/10 hover:text-content"
              >
                <X className="size-3.5" />
              </button>
            </div>

            <div className="mb-4 grid grid-cols-3 gap-1.5 text-center">
              <StatChip label="Nodes" value={filteredModel?.nodes.length ?? 0} />
              <StatChip label="Cycles" value={health.cycles.length} warn={health.cycles.length > 0} />
              <StatChip label="Audit Issues" value={auditFindings.length} warn={auditFindings.length > 0} />
            </div>

            {health.cycles.length > 0 ? (
              <div className="mb-4">
                <SectionLabel>Cycles ({health.cycles.length})</SectionLabel>
                <div className="flex flex-col gap-1.5">
                  {health.cycles.slice(0, 6).map((cyc, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => focusNode(cyc[0])}
                      className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-left text-[11.5px] text-content/85 hover:bg-amber-500/15"
                    >
                      <div className="font-medium text-amber-300">
                        Cycle #{idx + 1} ({cyc.length} nodes)
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-content/65">
                        {cyc.map((id) => (nodeTitleById.get(id) ?? id).split("/").pop()).join(" ↔ ")}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {auditFindings.length > 0 ? (
              <div className="mb-4">
                <SectionLabel>Open Code Audit Findings ({auditFindings.length})</SectionLabel>
                <div className="flex flex-col gap-1.5">
                  {auditFindings.slice(0, 10).map((f) => (
                    <div
                      key={f.id || f.file + f.symbol}
                      className="rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-[11.5px]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-semibold text-red-300">
                          {f.file.split(/[/\\]/).slice(-2).join("/")}
                        </span>
                        <span className="shrink-0 rounded bg-red-500/20 px-1 text-[10px] text-red-200">
                          sev {f.severity}
                        </span>
                      </div>
                      {f.summary ? (
                        <p className="mt-1 line-clamp-2 text-[11px] text-content/70">{f.summary}</p>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <SectionLabel>Top Coupling Hotspots ({health.hotspots.length})</SectionLabel>
            <div className="flex flex-col gap-1">
              {health.hotspots.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => focusNode(h.id)}
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-content/80 hover:bg-content/5 hover:text-content"
                >
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ background: NODE_COLORS[h.kind] ?? "#8a8a8a" }}
                  />
                  <span className="min-w-0 flex-1 truncate">{h.title}</span>
                  <span className="shrink-0 text-[10.5px] text-content/45">
                    {h.fanIn}↓ {h.fanOut}↑
                  </span>
                </button>
              ))}
            </div>
          </aside>
        ) : null}

        {/* Selected Node Detail Panel */}
        {detail ? (
          <DetailPanel
            detail={detail}
            reachDirection={reachDirection}
            onReachDirection={setReachDirection}
            metrics={health.metricsById.get(detail.id)}
            nodeFindings={findingsByNodeId.get(detail.id) ?? []}
            onTraceRouteFrom={() => {
              setRouteMode(true);
              setRouteSourceId(detail.id);
              setRouteTargetId(null);
            }}
            onClose={closeDetail}
            onFocus={focusNode}
            onMoved={() => {
              closeDetail();
              setReload((n) => n + 1);
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

function StatChip({ label, value, warn = false }: { label: string; value: number; warn?: boolean }) {
  return (
    <div
      className={`rounded-lg border px-2 py-2 ${
        warn ? "border-amber-500/40 bg-amber-500/10" : "border-stroke bg-content/[0.03]"
      }`}
    >
      <div className={`text-[15px] font-bold ${warn ? "text-amber-300" : "text-content"}`}>{value}</div>
      <div className="text-[10px] text-content/50">{label}</div>
    </div>
  );
}

function useConversationPeople() {
  const [memberId, setMemberId] = useState("");
  const [emails, setEmails] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    fetchMemberId().then((id) => alive && setMemberId(id)).catch(() => {});
    fetchTeamMemberEmails().then((map) => alive && setEmails(map)).catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return useCallback(
    (m: ConversationMessage): string | null => {
      if (!m.author_id && !m.author_node) return null;
      if (m.author_id && m.author_id === memberId) return "You";
      if (m.author_id && emails[m.author_id]) return emails[m.author_id];
      if (m.author_id) return `${m.author_id.slice(0, 8)}…`;
      return `node ${(m.author_node ?? "").slice(0, 8)}…`;
    },
    [emails, memberId],
  );
}

function DetailPanel({
  detail,
  reachDirection,
  onReachDirection,
  metrics,
  nodeFindings,
  onTraceRouteFrom,
  onClose,
  onFocus,
  onMoved,
}: {
  detail: GraphDetail;
  reachDirection: ReachDirection;
  onReachDirection: (dir: ReachDirection) => void;
  metrics?: { fanIn: number; fanOut: number; inCycle: boolean };
  nodeFindings: GraphAuditFinding[];
  onTraceRouteFrom: () => void;
  onClose: () => void;
  onFocus: (id: string) => void;
  onMoved: () => void;
}) {
  const [messages, setMessages] = useState<ConversationMessage[] | null>(null);
  const [projects, setProjects] = useState<string[]>([]);
  const [moving, setMoving] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const authorLabel = useConversationPeople();

  useEffect(() => {
    fetchProjectNames().then(setProjects).catch(() => setProjects([]));
  }, []);

  useEffect(() => {
    setMessages(null);
    if (!detail.isConversation) return;
    const controller = new AbortController();
    fetchConversationMessages(detail.id, controller.signal)
      .then(setMessages)
      .catch(() => {
        if (!controller.signal.aborted) setMessages([]);
      });
    return () => controller.abort();
  }, [detail.id, detail.isConversation]);

  const moveTo = async (project: string) => {
    if (!project || moving) return;
    setMoving(true);
    const key = `memory:graph-move:${detail.id}`;
    try {
      await moveConversation(detail.id, project);
      clearError(key);
      onMoved();
    } catch (reason) {
      reportError(key, `Couldn't move the conversation to ${project}`, {
        say: "The conversation was not moved. Try again in a moment.",
        details: reasonText(reason),
      });
    } finally {
      setMoving(false);
    }
  };

  return (
    <aside className="absolute inset-y-0 right-0 z-20 w-[332px] max-w-[85%] overflow-y-auto overscroll-none border-l border-stroke bg-background-base/88 px-4 py-4 backdrop-blur-xl">
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="absolute right-3 top-3 grid size-6 place-items-center rounded-md text-content/45 hover:bg-content/10 hover:text-content"
      >
        <X className="size-3.5" strokeWidth={1.75} />
      </button>

      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <span
          className="inline-block rounded-full px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-[0.07em] text-black"
          style={{ background: detail.color }}
        >
          {detail.kind}
        </span>
        {metrics?.inCycle ? (
          <span className="rounded-full border border-amber-400/50 bg-amber-400/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
            In cycle
          </span>
        ) : null}
        {nodeFindings.length > 0 ? (
          <span className="rounded-full bg-red-500/20 px-2 py-0.5 text-[10px] font-semibold text-red-300">
            {nodeFindings.length} audit issue{nodeFindings.length === 1 ? "" : "s"}
          </span>
        ) : null}
      </div>

      <div className="mb-1 pr-6 text-[14px] font-semibold leading-normal break-words text-content select-text">
        {detail.title}
      </div>
      <div className="mb-3 text-[12px] text-content/50">
        {detail.meta}
        {metrics ? ` · ${metrics.fanIn} in / ${metrics.fanOut} out` : ""}
      </div>

      {/* Archify Reach & Route controls */}
      {!detail.id.startsWith("root:") ? (
        <div className="mb-3.5 flex flex-wrap items-center gap-1.5">
          <div className="inline-flex rounded-md border border-stroke p-0.5 text-[11px]">
            {(["both", "upstream", "downstream"] as ReachDirection[]).map((dir) => (
              <button
                key={dir}
                type="button"
                onClick={() => onReachDirection(dir)}
                className={`rounded px-2 py-0.5 capitalize transition-colors ${
                  reachDirection === dir
                    ? "bg-accent/18 font-medium text-content"
                    : "text-content/50 hover:text-content"
                }`}
              >
                {dir}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onTraceRouteFrom}
            className="inline-flex items-center gap-1 rounded-md border border-stroke px-2 py-1 text-[11px] text-content/75 hover:border-amber-400/60 hover:text-amber-300"
          >
            <Sparkles className="size-3" />
            Route from here
          </button>
        </div>
      ) : null}

      {/* Audit Findings for this File/Folder */}
      {nodeFindings.length > 0 ? (
        <div className="mb-4">
          <SectionLabel>Audit Findings ({nodeFindings.length})</SectionLabel>
          <div className="flex flex-col gap-1.5">
            {nodeFindings.map((f) => (
              <div
                key={f.id || f.symbol + f.summary}
                className="rounded-lg border border-red-500/30 bg-red-500/10 p-2.5 text-[11.5px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-red-300">
                    {f.symbol || f.category} (sev {f.severity})
                  </span>
                  <button
                    type="button"
                    title="Copy fix task for agent"
                    onClick={() => {
                      const prompt = `Fix audit finding in ${f.file}${f.symbol ? ` (${f.symbol})` : ""}: ${f.summary}`;
                      void navigator.clipboard?.writeText(prompt);
                      setCopiedId(f.id);
                      window.setTimeout(() => setCopiedId(null), 1500);
                    }}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-content/70 hover:bg-content/10 hover:text-content"
                  >
                    <Copy className="size-3" />
                    {copiedId === f.id ? "Copied" : "Copy fix"}
                  </button>
                </div>
                {f.summary ? <p className="mt-1 text-content/75">{f.summary}</p> : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {detail.isConversation ? (
        <ConversationDetailSection
          projects={projects}
          moving={moving}
          messages={messages}
          authorLabel={authorLabel}
          onMoveTo={(project) => void moveTo(project)}
        />
      ) : null}

      {detail.neighbors.length > 0 ? (
        <ConnectedNeighborsSection neighbors={detail.neighbors} onFocus={onFocus} />
      ) : null}
    </aside>
  );
}

function ConversationDetailSection({
  projects,
  moving,
  messages,
  authorLabel,
  onMoveTo,
}: {
  projects: string[];
  moving: boolean;
  messages: ConversationMessage[] | null;
  authorLabel: (m: ConversationMessage) => string | null;
  onMoveTo: (project: string) => void;
}) {
  return (
    <>
      <div className="mb-3.5 flex flex-wrap items-center gap-2">
        <span className="text-[11px] text-content/50">Move to</span>
        <div className="min-w-0 flex-1">
          <SearchableSelect
            label="Move to project"
            value=""
            placeholder="project…"
            searchPlaceholder="Search projects…"
            options={[...projects.map((p) => ({ value: p, label: p })), { value: "general", label: "general" }]}
            onChange={onMoveTo}
            disabled={moving}
          />
        </div>
        {moving ? <span className="text-[11px] text-content/50">moving…</span> : null}
      </div>

      <SectionLabel>Conversation {messages ? `(${messages.length})` : ""}</SectionLabel>
      <div className="mb-4">
        {messages === null ? (
          <p className="text-[12px] text-content/45">loading chat…</p>
        ) : messages.length === 0 ? (
          <p className="text-[12px] text-content/45">no messages stored.</p>
        ) : (
          <div className="flex flex-col gap-2">
            {messages.map((m, i) => (
              <ConversationMessageBubble key={m.idx ?? i} message={m} who={authorLabel(m)} />
            ))}
          </div>
        )}
      </div>
    </>
  );
}

function ConversationMessageBubble({ message, who }: { message: ConversationMessage; who: string | null }) {
  const mine = message.role === "user";
  return (
    <div
      className={`max-w-[92%] rounded-lg border border-stroke px-2.5 py-2 ${
        mine ? "self-end bg-accent/10" : "self-start bg-content/5"
      }`}
    >
      <div className="mb-0.5 flex flex-wrap items-center gap-1.5">
        <span className={`text-[9.5px] font-bold uppercase tracking-[0.06em] ${mine ? "text-accent" : "text-content/55"}`}>
          {mine ? "You" : message.role === "assistant" ? "Assistant" : message.role}
        </span>
        {who ? (
          <span
            title={message.author_node ? `signed by node ${message.author_node} (verified)` : undefined}
            className="rounded border border-stroke px-1.5 py-px text-[9.5px] font-bold tracking-[0.04em] text-content/60"
          >
            {who}
          </span>
        ) : null}
      </div>
      <div className="text-[12.5px] leading-normal whitespace-pre-wrap break-words text-content/80 select-text">
        {message.content.length > 800 ? `${message.content.slice(0, 800)}…` : message.content}
      </div>
    </div>
  );
}

function ConnectedNeighborsSection({
  neighbors,
  onFocus,
}: {
  neighbors: GraphDetail["neighbors"];
  onFocus: (id: string) => void;
}) {
  return (
    <>
      <SectionLabel>Connected ({neighbors.length})</SectionLabel>
      {neighbors.map((n) => (
        <button
          key={n.id}
          type="button"
          onClick={() => onFocus(n.id)}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-content/75 hover:bg-content/5 hover:text-content"
        >
          <span className="size-2 shrink-0 rounded-full" style={{ background: n.color }} />
          <span className="min-w-0 truncate">{n.title}</span>
        </button>
      ))}
    </>
  );
}

function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <div className="mb-2 text-[11px] font-bold uppercase tracking-[0.08em] text-content/50">
      {children}
    </div>
  );
}
