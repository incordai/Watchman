// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { LoaderCircle } from "../../../shared/ui/icons";
import {
  fetchMemoryGraph,
  MEMORY_ENGINE_ORIGIN,
  type MemoryGraph,
} from "../model/memoryEngine";
import { memoryStats } from "../model/memoryStats";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import {
  AreaChart,
  CHART_COLORS,
  Donut,
  Gauge,
  Histogram,
  kindColor,
  RankBars,
  rankColor,
} from "./charts";

/** Same cap and cadence as the Incord dashboard, so both show the same figures. */
const GRAPH_MAX_NODES = 6000;
const REFRESH_MS = 30_000;

function useMemoryGraph() {
  const [graph, setGraph] = useState<MemoryGraph | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current: AbortController | null = null;
    const load = () => {
      current?.abort();
      const controller = new AbortController();
      current = controller;
      fetchMemoryGraph(GRAPH_MAX_NODES, controller.signal)
        .then((next) => {
          setGraph(next);
          setFailed(false);
          clearError("memory:overview-graph");
        })
        .catch((reason: unknown) => {
          if (controller.signal.aborted) return;
          setFailed(true);
          reportError(
            "memory:overview-graph",
            "Couldn't read the memory graph",
            {
              say: "The memory overview could not be loaded. Check that Incord is running, then try again.",
              details: `Watchman reads memory from Incord at ${MEMORY_ENGINE_ORIGIN} — is Incord running? (${reasonText(reason)})`,
            },
          );
        });
    };
    load();
    const interval = window.setInterval(load, REFRESH_MS);
    return () => {
      window.clearInterval(interval);
      current?.abort();
    };
  }, []);

  return { graph, failed };
}

/** The Incord dashboard's home page: the memory graph at a glance. */
export function OverviewPage() {
  const { graph, failed } = useMemoryGraph();
  const stats = useMemo(() => (graph ? memoryStats(graph) : null), [graph]);
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();

  // The page is drawn at once and the figures fill in: the export behind them
  // can take many seconds on a large memory. A later refresh that fails keeps
  // the last good figures on screen.
  const pending = <Pending failed={failed} />;
  const dash = stats ? undefined : () => "—";

  const latest = stats?.newestTs
    ? new Date(stats.newestTs * 1000).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      })
    : "—";

  return (
    <div
      ref={lockOverscroll}
      className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-none"
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-3.5 pt-5 pb-10 sm:px-6">
        {/* The same row as Tool records: two across, four from 900px. */}
        <div className="grid grid-cols-2 gap-3 min-[900px]:grid-cols-4">
          <Tile>
            <Gauge
              value={stats?.nodeCount ?? 0}
              max={Math.max(2000, stats?.nodeCount ?? 0)}
              label="Memories"
              sub="nodes"
              color={CHART_COLORS.project}
              format={dash}
            />
          </Tile>
          <Tile>
            <Gauge
              value={stats?.edgeCount ?? 0}
              max={Math.max(5000, stats?.edgeCount ?? 0)}
              label="Connections"
              sub="edges"
              color={CHART_COLORS.conversation}
              delay={90}
              format={dash}
            />
          </Tile>
          <Tile>
            <Gauge
              value={Math.round(stats?.connectedPct ?? 0)}
              max={100}
              label="Linked"
              sub="% wired"
              color={CHART_COLORS.file}
              format={dash ?? ((v) => `${Math.round(v)}%`)}
              delay={180}
            />
          </Tile>
          <Tile>
            <Gauge
              value={stats?.spaces ?? 0}
              max={Math.max(10, stats?.spaces ?? 0)}
              label="Spaces"
              sub="projects"
              color={CHART_COLORS.company}
              delay={270}
              format={dash}
            />
          </Tile>
        </div>

        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] gap-3">
          <Tile
            title="Memory growth"
            aside={stats ? `${stats.stampedCount.toLocaleString()} dated · latest ${latest}` : undefined}
          >
            {stats ? (
              <AreaChart
                data={stats.growth}
                color={CHART_COLORS.project}
                valueLabel="memories"
              />
            ) : (
              pending
            )}
          </Tile>
          <Tile title="What's in memory">
            {stats ? (
              <Donut
                rows={stats.kinds.map((row) => ({ ...row, color: kindColor(row.label) }))}
                total={stats.nodeCount}
                totalLabel="memories"
              />
            ) : (
              pending
            )}
          </Tile>
        </div>

        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] gap-3">
          <Tile title="Biggest spaces" aside={stats ? `${stats.spaces} total` : undefined}>
            {stats ? (
              <RankBars
                rows={stats.topSpaces.map((row, i) => ({ ...row, color: rankColor(i) }))}
              />
            ) : (
              pending
            )}
          </Tile>
          <Tile title="Connection shape" aside="links per memory">
            {stats ? (
              <>
                <Histogram buckets={stats.degreeBuckets} color={CHART_COLORS.conversation} />
                <div className="mt-3.5 grid grid-cols-3 gap-2.5 border-t border-stroke pt-3">
                  <Stat label="Edges / memory" value={stats.density.toFixed(1)} />
                  <Stat
                    label="Orphans"
                    value={stats.orphans.toLocaleString()}
                    warn={stats.connectedPct < 60}
                  />
                  <Stat
                    label="Undated"
                    value={stats.undated.toLocaleString()}
                  />
                </div>
              </>
            ) : (
              pending
            )}
          </Tile>
        </div>
      </div>
    </div>
  );
}

/**
 * A tile's body while the memory graph is still being read, or could not be.
 * Why it could not be is said in the error card, not here.
 */
function Pending({ failed }: { failed: boolean }) {
  return failed ? (
    <p className="py-6 text-center text-[12px] leading-snug text-content/45">Not available</p>
  ) : (
    <p className="flex items-center justify-center gap-2 py-6 text-[12px] text-content/45">
      <LoaderCircle className="size-4 animate-spin" />
      Reading the memory graph…
    </p>
  );
}

export function Tile({
  title,
  aside,
  children,
}: {
  title?: string;
  aside?: string;
  children: ReactNode;
}) {
  return (
    // On hover the surface lifts a hair and its edge catches the light, as the
    // Incord dashboard's tiles do.
    <section className="min-w-0 overflow-hidden rounded-xl border border-stroke bg-content/[0.03] p-4 shadow-[0_18px_40px_-22px_rgba(0,0,0,0.9)] transition-[transform,box-shadow,border-color] duration-200 ease-[cubic-bezier(.2,.8,.2,1)] hover:-translate-y-0.5 hover:border-content/15 hover:shadow-[0_22px_46px_-20px_rgba(0,0,0,0.92)] motion-reduce:transition-none motion-reduce:hover:translate-y-0">
      {title ? (
        <header className="mb-3 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h2 className="min-w-0 flex-1 truncate text-[13px] font-medium text-content">
            {title}
          </h2>
          {aside ? (
            <span className="max-w-full shrink-0 truncate text-[11px] tabular-nums text-content/45">
              {aside}
            </span>
          ) : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}

export function Stat({
  label,
  value,
  warn = false,
}: {
  label: string;
  value: string;
  warn?: boolean;
}) {
  return (
    <div className="min-w-0">
      <div className="truncate text-[10.5px] uppercase tracking-[0.06em] text-content/45">
        {label}
      </div>
      <div
        className={`mt-0.5 text-[15px] font-semibold tabular-nums ${
          warn ? "text-amber-500" : "text-content"
        }`}
      >
        {value}
      </div>
    </div>
  );
}
