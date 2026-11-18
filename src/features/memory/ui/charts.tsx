// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useId, useRef, useState, type MouseEvent } from "react";
import type {
  CountRow,
  DegreeBucket,
  GrowthPoint,
} from "../model/memoryStats";

/**
 * Chart colours carried over from the Incord dashboard's validated palette. The
 * worst pair is close for tritan vision, so every chart also labels its values:
 * colour is never the only way to tell two series apart.
 */
export const CHART_COLORS = {
  project: "#ee4300",
  conversation: "#4788e8",
  file: "#00a36f",
  company: "#009db7",
  chat: "#a855f7",
  topic: "#b47f00",
} as const;

const RANK_ORDER = [
  CHART_COLORS.project,
  CHART_COLORS.conversation,
  CHART_COLORS.file,
  CHART_COLORS.company,
  CHART_COLORS.chat,
  CHART_COLORS.topic,
];

const KIND_COLOR: Record<string, string> = {
  File: CHART_COLORS.file,
  Tag: CHART_COLORS.topic,
  Conversation: CHART_COLORS.conversation,
  Project: CHART_COLORS.project,
  Company: CHART_COLORS.company,
  Chat: CHART_COLORS.chat,
};

export const kindColor = (kind: string) => KIND_COLOR[kind] ?? CHART_COLORS.chat;
export const rankColor = (index: number) => RANK_ORDER[index % RANK_ORDER.length];

const EASE_OUT = "cubic-bezier(.2,.8,.2,1)";

function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** False on the first frame, true after it, so CSS transitions play on mount. */
function useEntered(): boolean {
  const [entered, setEntered] = useState(false);
  useEffect(() => {
    if (prefersReducedMotion()) {
      setEntered(true);
      return;
    }
    const id = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(id);
  }, []);
  return entered;
}

const shortDate = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });

const compact = (v: number) =>
  v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${Math.round(v)}`;

/**
 * A 270° instrument dial. On mount the needle sweeps up from zero like an
 * instrument powering on: the arc fills, the ticks light in sequence and the
 * figure counts up, all from ONE animated value so they never disagree.
 */
export function Gauge({
  value,
  max,
  label,
  sub,
  color,
  size = 108,
  delay = 0,
  format = compact,
}: {
  value: number;
  max: number;
  label: string;
  sub?: string;
  color: string;
  size?: number;
  /** Stagger between dials so the panel powers on in a cascade. */
  delay?: number;
  format?: (v: number) => string;
}) {
  const target = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const [p, setP] = useState(0);
  const [hover, setHover] = useState(false);
  const raf = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (prefersReducedMotion()) {
      setP(target);
      return;
    }
    const duration = 1100;
    let start = 0;
    const tick = (now: number) => {
      if (!start) start = now + delay;
      const t = Math.min(1, Math.max(0, (now - start) / duration));
      setP((1 - Math.pow(1 - t, 3)) * target);
      if (t < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => {
      if (raf.current) cancelAnimationFrame(raf.current);
    };
  }, [target, delay]);

  const r = size / 2 - 10;
  const c = 2 * Math.PI * r;
  const sweep = 0.75;
  const ticks = 28;
  const mid = size / 2;
  const glow = hover ? 12 : 6;

  // The label sits under the dial, centred: beside a 108px dial it was crammed
  // against the dial's glow, and spilled out of a quarter-width tile.
  return (
    <div
      className="flex cursor-default flex-col items-center gap-2"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <div
        className="relative shrink-0"
        style={{
          width: size,
          height: size,
          transform: hover ? "scale(1.04)" : "scale(1)",
          transition: `transform 220ms ${EASE_OUT}`,
        }}
      >
        <svg
          width={size}
          height={size}
          className="block rotate-[135deg] text-content/10"
          aria-hidden
        >
          <circle
            cx={mid}
            cy={mid}
            r={r}
            fill="none"
            stroke="currentColor"
            strokeWidth={7}
            strokeDasharray={`${c * sweep} ${c}`}
            strokeLinecap="round"
          />
          <circle
            cx={mid}
            cy={mid}
            r={r}
            fill="none"
            stroke={color}
            strokeWidth={hover ? 8 : 7}
            strokeDasharray={`${c * sweep * p} ${c}`}
            strokeLinecap="round"
            style={{
              filter: `drop-shadow(0 0 ${glow}px ${color})`,
              transition: "stroke-width 220ms ease-out, filter 220ms ease-out",
            }}
          />
        </svg>
        <svg
          width={size}
          height={size}
          className="absolute inset-0 text-content/15"
          aria-hidden
        >
          {Array.from({ length: ticks }, (_, i) => {
            const t = i / (ticks - 1);
            const on = t <= p;
            const rad = ((-225 + t * 270) * Math.PI) / 180;
            const r1 = r - 11;
            const r2 = r - (on ? 16 : 14);
            return (
              <line
                key={i}
                x1={mid + r1 * Math.cos(rad)}
                y1={mid + r1 * Math.sin(rad)}
                x2={mid + r2 * Math.cos(rad)}
                y2={mid + r2 * Math.sin(rad)}
                stroke={on ? color : "currentColor"}
                strokeWidth={on ? 1.6 : 1}
                strokeLinecap="round"
                style={
                  on && hover
                    ? { filter: `drop-shadow(0 0 3px ${color})` }
                    : undefined
                }
              />
            );
          })}
        </svg>
        <div className="absolute inset-0 grid place-items-center text-center">
          <div>
            <div
              className="text-[22px] font-bold leading-none tabular-nums text-content"
              style={{
                textShadow: hover ? `0 0 14px ${color}` : "none",
                transition: "text-shadow 220ms ease-out",
              }}
            >
              {format(p * max)}
            </div>
            {sub ? (
              <div className="mt-1 text-[9.5px] tracking-[0.04em] text-content/45">
                {sub}
              </div>
            ) : null}
          </div>
        </div>
      </div>
      <div
        className={`min-w-0 max-w-full truncate text-center text-[10.5px] font-bold uppercase tracking-[0.09em] transition-colors duration-200 ${
          hover ? "text-content/80" : "text-content/55"
        }`}
      >
        {label}
      </div>
    </div>
  );
}

/**
 * Cumulative growth. The curve traces itself left to right so the history is
 * SEEN accumulating; the crosshair snaps to real points and never interpolates.
 */
export function AreaChart({
  data,
  color,
  height = 168,
  valueLabel,
}: {
  data: GrowthPoint[];
  color: string;
  height?: number;
  valueLabel: string;
}) {
  const gradientId = `memory-area-${useId().replace(/:/g, "")}`;
  const wrap = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const entered = useEntered();

  if (data.length < 2) {
    return (
      <div
        className="grid place-items-center text-[12px] text-content/45"
        style={{ height }}
      >
        Not enough history yet
      </div>
    );
  }

  const W = 100;
  const H = 100;
  const padTop = 6;
  const padBottom = 12;
  const t0 = data[0].t;
  const t1 = data[data.length - 1].t;
  const vmax = Math.max(...data.map((d) => d.v)) || 1;
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
  const y = (v: number) => padTop + (1 - v / vmax) * (H - padTop - padBottom);
  const line = data
    .map((d, i) => `${i ? "L" : "M"}${x(d.t).toFixed(2)},${y(d.v).toFixed(2)}`)
    .join(" ");
  const area = `${line} L${W},${H - padBottom} L0,${H - padBottom} Z`;

  const onMove = (event: MouseEvent) => {
    const rect = wrap.current?.getBoundingClientRect();
    if (!rect) return;
    const px = ((event.clientX - rect.left) / rect.width) * W;
    let best = 0;
    let bestDistance = Infinity;
    data.forEach((d, i) => {
      const distance = Math.abs(x(d.t) - px);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i;
      }
    });
    setHover(best);
  };

  const point = hover == null ? null : data[hover];

  return (
    <div
      ref={wrap}
      className="relative"
      style={{ height }}
      onMouseMove={onMove}
      onMouseLeave={() => setHover(null)}
    >
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="block size-full text-content/10"
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.34" />
            <stop offset="100%" stopColor={color} stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((g) => {
          const gy = padTop + g * (H - padTop - padBottom);
          return (
            <line
              key={g}
              x1="0"
              x2={W}
              y1={gy}
              y2={gy}
              stroke="currentColor"
              strokeWidth="0.5"
              vectorEffect="non-scaling-stroke"
            />
          );
        })}
        <path
          d={area}
          fill={`url(#${gradientId})`}
          style={{
            opacity: entered ? 1 : 0,
            transition: "opacity 900ms ease-out 350ms",
          }}
        />
        <path
          d={line}
          fill="none"
          stroke={color}
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
          strokeLinejoin="round"
          strokeLinecap="round"
          pathLength={1}
          style={{
            filter: `drop-shadow(0 0 5px color-mix(in srgb, ${color} 55%, transparent))`,
            strokeDasharray: 1,
            strokeDashoffset: entered ? 0 : 1,
            transition: "stroke-dashoffset 1200ms cubic-bezier(.3,.7,.3,1)",
          }}
        />
        {point ? (
          <>
            <line
              x1={x(point.t)}
              x2={x(point.t)}
              y1={padTop}
              y2={H - padBottom}
              stroke={color}
              strokeWidth="1"
              strokeDasharray="3 3"
              vectorEffect="non-scaling-stroke"
              opacity="0.6"
            />
            <circle
              cx={x(point.t)}
              cy={y(point.v)}
              r="3.2"
              fill={color}
              stroke="var(--color-background-base)"
              strokeWidth="1.6"
              vectorEffect="non-scaling-stroke"
            />
          </>
        ) : null}
      </svg>
      <div className="mt-0.5 flex justify-between text-[10px] text-content/45">
        <span>{shortDate(t0)}</span>
        <span>{shortDate(t1)}</span>
      </div>
      {point ? (
        <div
          role="tooltip"
          className="pointer-events-none absolute top-0 w-30 rounded-lg border border-stroke bg-background-base/80 px-2 py-1.5 shadow-lg backdrop-blur-md"
          style={{
            left: `min(max(0px, ${(x(point.t) / W) * 100}% - 60px), calc(100% - 120px))`,
          }}
        >
          <div className="text-[10px] text-content/50">{shortDate(point.t)}</div>
          <div className="text-[13px] font-bold tabular-nums text-content">
            {point.v.toLocaleString()}{" "}
            <span className="text-[10px] font-normal text-content/50">
              {valueLabel}
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Composition ring; the legend carries counts, so colour is never alone. */
export function Donut({
  rows,
  total,
  totalLabel,
  size = 132,
}: {
  rows: (CountRow & { color: string })[];
  total: number;
  totalLabel: string;
  size?: number;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const entered = useEntered();
  const sum = rows.reduce((acc, row) => acc + row.value, 0) || 1;
  const r = size / 2 - 8;
  const c = 2 * Math.PI * r;
  const gap = 2;

  let acc = 0;
  const segments = rows.map((row) => {
    const frac = row.value / sum;
    const segment = {
      ...row,
      frac,
      len: Math.max(0, c * frac - gap),
      offset: -acc * c,
    };
    acc += frac;
    return segment;
  });

  return (
    <div className="flex flex-wrap items-center gap-4">
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="block -rotate-90">
          {segments.map((s) => (
            <circle
              key={s.label}
              cx={size / 2}
              cy={size / 2}
              r={r}
              fill="none"
              stroke={s.color}
              strokeWidth={hover === s.label ? 15 : 12}
              strokeDasharray={`${entered ? s.len : 0} ${c}`}
              strokeDashoffset={s.offset}
              onMouseEnter={() => setHover(s.label)}
              onMouseLeave={() => setHover(null)}
              className="cursor-pointer"
              style={{
                opacity: hover && hover !== s.label ? 0.35 : 1,
                filter:
                  hover === s.label ? `drop-shadow(0 0 8px ${s.color})` : "none",
                transition: `stroke-dasharray 950ms ${EASE_OUT}, opacity 160ms ease-out, stroke-width 160ms ease-out, filter 160ms ease-out`,
              }}
            />
          ))}
        </svg>
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
          <div>
            <div className="text-[20px] font-bold leading-none tabular-nums text-content">
              {total.toLocaleString()}
            </div>
            <div className="mt-1 text-[9.5px] uppercase tracking-[0.05em] text-content/45">
              {totalLabel}
            </div>
          </div>
        </div>
      </div>
      <div className="grid min-w-32 flex-1 gap-1.5">
        {segments.map((s) => (
          <div
            key={s.label}
            onMouseEnter={() => setHover(s.label)}
            onMouseLeave={() => setHover(null)}
            className="flex cursor-pointer items-center gap-2 text-[12px]"
            style={{
              opacity: hover && hover !== s.label ? 0.45 : 1,
              transition: "opacity 160ms ease-out",
            }}
          >
            <span
              className="size-[9px] shrink-0 rounded-[3px]"
              style={{ background: s.color }}
            />
            <span className="min-w-0 flex-1 truncate text-content/75">
              {s.label}
            </span>
            <span className="font-semibold tabular-nums text-content">
              {s.value.toLocaleString()}
            </span>
            <span className="w-8 text-right text-[10.5px] tabular-nums text-content/45">
              {(s.frac * 100).toFixed(0)}%
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Ranked bars that grow out of the baseline in turn, each directly labelled. */
export function RankBars({ rows }: { rows: (CountRow & { color: string })[] }) {
  const entered = useEntered();
  if (!rows.length) {
    return (
      <div className="py-2 text-[12px] text-content/45">Nothing ingested yet</div>
    );
  }
  const top = Math.max(...rows.map((row) => row.value), 1);
  return (
    <div className="grid gap-[11px]">
      {rows.map((row, i) => (
        <div key={row.label} className="grid gap-[5px]">
          <div className="flex items-baseline gap-2 text-[12px]">
            <span className="min-w-0 flex-1 truncate text-content/75" title={row.label}>
              {row.label}
            </span>
            <span className="font-bold tabular-nums text-content">
              {row.value.toLocaleString()}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded bg-content/5">
            <div
              className="h-full rounded"
              style={{
                width: entered ? `${Math.max(2, (row.value / top) * 100)}%` : "0%",
                // color-mix, not string concat: `${color}cc` on a CSS var is invalid.
                background: `linear-gradient(90deg, color-mix(in srgb, ${row.color} 75%, #000), ${row.color})`,
                boxShadow: `0 0 10px color-mix(in srgb, ${row.color} 45%, transparent)`,
                transition: `width 850ms ${EASE_OUT} ${i * 60}ms`,
              }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Degree histogram on a log scale; columns rise in turn and glow on hover. */
export function Histogram({
  buckets,
  color,
  height = 132,
}: {
  buckets: DegreeBucket[];
  color: string;
  height?: number;
}) {
  const entered = useEntered();
  const [hover, setHover] = useState<number | null>(null);
  if (!buckets.some((b) => b.value > 0)) {
    return (
      <div
        className="grid place-items-center text-[12px] text-content/45"
        style={{ height }}
      >
        No edges yet
      </div>
    );
  }
  // log1p keeps an empty bucket at a true zero and a bucket of one visible.
  const scale = (v: number) => Math.log10(v + 1);
  const top = Math.max(...buckets.map((b) => scale(b.value)), 1);
  const hovered = hover == null ? null : buckets[hover];

  return (
    <div className="flex flex-col">
      <div className="flex items-end gap-1.5" style={{ height }}>
        {buckets.map((b, i) => {
          const active = hover === i;
          return (
            <div
              key={b.label}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              className="flex h-full min-w-0 flex-1 cursor-default flex-col items-center justify-end gap-[5px]"
            >
              <span
                className={`text-[10.5px] font-bold tabular-nums ${
                  active ? "text-content" : "text-content/50"
                }`}
                style={{
                  opacity: entered ? 1 : 0,
                  transition: `opacity 400ms ease-out ${300 + i * 55}ms, color 160ms ease-out`,
                }}
              >
                {b.value.toLocaleString()}
              </span>
              <div
                className="w-full"
                style={{
                  height: entered
                    ? `${Math.max((scale(b.value) / top) * 100, b.value > 0 ? 3 : 0)}%`
                    : "0%",
                  borderRadius: "5px 5px 2px 2px",
                  background: `linear-gradient(180deg, ${color}, color-mix(in srgb, ${color} 30%, transparent))`,
                  boxShadow: active
                    ? `0 0 16px color-mix(in srgb, ${color} 60%, transparent)`
                    : "none",
                  transform: active ? "scaleY(1.03)" : "scaleY(1)",
                  transformOrigin: "bottom",
                  transition: `height 800ms ${EASE_OUT} ${i * 55}ms, box-shadow 160ms ease-out, transform 160ms ease-out`,
                }}
              />
            </div>
          );
        })}
      </div>
      <div className="mt-[7px] flex gap-1.5">
        {buckets.map((b, i) => (
          <span
            key={b.label}
            className={`min-w-0 flex-1 text-center text-[10px] tabular-nums transition-colors duration-150 ${
              hover === i ? "text-content/80" : "text-content/45"
            }`}
          >
            {b.label}
          </span>
        ))}
      </div>
      <div className="mt-[9px] text-center text-[10px] text-content/45">
        {hovered ? hovered.hint : "links per memory · bar height is log scale"}
      </div>
    </div>
  );
}
