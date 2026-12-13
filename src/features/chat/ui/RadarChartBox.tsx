// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useId, useMemo, useState } from "react";
import { ema, macd } from "../../browser/model/marketData";
import type { AiOutlook, RadarChartAsset } from "../model/chatCardsData";

export interface RadarChartBoxProps {
  assets: RadarChartAsset[];
  /** Render seamlessly inside an existing card without creating a second nested box. */
  embedded?: boolean;
  /** Omit top divider when this embedded section is the first block in its container. */
  embeddedFirst?: boolean;
}

type TimeframeKey = "24H" | "7D" | "30D";

function currencyPrefix(currency?: string): string {
  switch ((currency ?? "USD").toUpperCase()) {
    case "INR":
      return "₹";
    case "GBP":
    case "GBX":
      return "£";
    case "EUR":
      return "€";
    case "JPY":
    case "CNY":
      return "¥";
    case "HKD":
      return "HK$";
    case "CAD":
      return "C$";
    case "AUD":
      return "A$";
    case "KRW":
      return "₩";
    default:
      return "$";
  }
}

function fmtPrice(v: number, currency?: string, assetClass?: string, symbol?: string): string {
  if (!Number.isFinite(v)) return "--";
  const upperSym = (symbol ?? "").toUpperCase();
  if (assetClass === "yield" || upperSym === "^TNX" || upperSym === "^TYX" || upperSym === "^FVX" || upperSym === "^IRX") {
    return `${v.toFixed(3)}%`;
  }
  if (assetClass === "index" || upperSym.startsWith("^") || upperSym === "000001.SS" || upperSym === "399001.SZ") {
    return Math.abs(v) >= 1000
      ? v.toLocaleString(undefined, { maximumFractionDigits: 2 })
      : v.toFixed(2);
  }
  if (currency === "GBp") {
    const num = Math.abs(v) >= 1000
      ? v.toLocaleString(undefined, { maximumFractionDigits: 1 })
      : v.toFixed(2);
    return `${num}p`;
  }
  const prefix = currencyPrefix(currency);
  if (Math.abs(v) >= 1000) return `${prefix}${v.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
  if (Math.abs(v) >= 10) return `${prefix}${v.toFixed(2)}`;
  return `${prefix}${v.toFixed(4)}`;
}

function fmtSignedPct(v: number): string {
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function buildSmoothPath(pts: Array<{ x: number; y: number }>): string {
  if (pts.length === 0) return "";
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 1; i < pts.length; i += 1) {
    const p0 = pts[i - 1];
    const p1 = pts[i];
    const cx = ((p0.x + p1.x) / 2).toFixed(1);
    d += ` C ${cx} ${p0.y.toFixed(1)}, ${cx} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

function MiniSparkline({ closes, up }: { closes: number[]; up: boolean }) {
  const sample = closes.slice(-18);
  if (sample.length < 2) return null;
  const min = Math.min(...sample);
  const max = Math.max(...sample);
  const span = Math.max(1e-6, max - min);
  const pts = sample
    .map((v, i) => {
      const x = (i / (sample.length - 1)) * 34;
      const y = 13 - ((v - min) / span) * 11;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg width="34" height="14" viewBox="0 0 34 14" fill="none" aria-hidden="true">
      <polyline
        points={pts}
        fill="none"
        stroke={up ? "var(--wm-chart-sage)" : "var(--wm-chart-orange)"}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function AiOutlookBadge({ outlook }: { outlook: AiOutlook }) {
  const dirClass =
    outlook.direction === "up"
      ? "wm-dir-pill wm-dir-up"
      : outlook.direction === "down"
        ? "wm-dir-pill wm-dir-down"
        : "wm-dir-pill wm-dir-neutral";
  const needleAngle =
    outlook.direction === "up"
      ? 35 + ((outlook.confidence - 50) / 45) * 35
      : outlook.direction === "down"
        ? -35 - ((outlook.confidence - 50) / 45) * 35
        : 0;
  const needleRad = ((needleAngle - 90) * Math.PI) / 180;
  const nx = 26 + Math.cos(needleRad) * 16;
  const ny = 27 + Math.sin(needleRad) * 16;

  return (
    <div className="wm-ai-outlook-box" data-ai-outlook={outlook.direction}>
      <div className="relative h-[32px] w-[52px] shrink-0" aria-hidden="true">
        <svg viewBox="0 0 52 32" width="52" height="32">
          <path
            d="M 6 27 A 20 20 0 0 1 19 8.2"
            fill="none"
            stroke="var(--wm-chart-orange)"
            strokeWidth="3.5"
            strokeLinecap="round"
            opacity="0.7"
          />
          <path
            d="M 21 7.6 A 20 20 0 0 1 31 7.6"
            fill="none"
            stroke="var(--wm-chart-muted)"
            strokeWidth="3.5"
            strokeLinecap="round"
            opacity="0.4"
          />
          <path
            d="M 33 8.2 A 20 20 0 0 1 46 27"
            fill="none"
            stroke="var(--wm-chart-sage)"
            strokeWidth="3.5"
            strokeLinecap="round"
            opacity="0.82"
          />
          <line
            x1="26"
            y1="27"
            x2={nx.toFixed(1)}
            y2={ny.toFixed(1)}
            stroke="var(--color-content)"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <circle cx="26" cy="27" r="2.6" fill="var(--color-content)" />
        </svg>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-center justify-between gap-2 text-[11px] font-semibold">
          <span className={dirClass}>
            {outlook.direction === "up" ? "▲" : outlook.direction === "down" ? "▼" : "•"}{" "}
            {outlook.label}
          </span>
          <span className="font-mono text-[10.5px] text-content/65 tabular-nums">
            {outlook.confidence}%
          </span>
        </div>
        <div className="wm-ai-meter-track" aria-label={`Bull ${outlook.bullPct}%, Bear ${outlook.bearPct}%`}>
          <span style={{ width: `${outlook.bullPct}%`, background: "var(--wm-chart-sage)" }} />
          <span
            style={{
              width: `${outlook.neutralPct}%`,
              background: "color-mix(in srgb, var(--color-content) 26%, transparent)",
            }}
          />
          <span style={{ width: `${outlook.bearPct}%`, background: "var(--wm-chart-orange)" }} />
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-content/60">
          {outlook.signals.slice(0, 3).map((sig) => (
            <span key={sig} className="inline-flex items-center gap-1">
              <span
                className="inline-block h-[5px] w-[5px] rounded-full"
                style={{
                  background:
                    outlook.direction === "up"
                      ? "var(--wm-chart-sage)"
                      : outlook.direction === "down"
                        ? "var(--wm-chart-orange)"
                        : "var(--wm-chart-blue)",
                }}
              />
              {sig}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

function SingleAssetChart({ asset, compact = false }: { asset: RadarChartAsset; compact?: boolean }) {
  const uid = useId().replace(/:/g, "");
  const [timeframe, setTimeframe] = useState<TimeframeKey>("7D");
  const [showAiCone, setShowAiCone] = useState<boolean>(true);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const sliced = useMemo(() => {
    const n = asset.closes.length;
    const count =
      timeframe === "24H"
        ? Math.min(n, 20)
        : timeframe === "7D"
          ? Math.min(n, 36)
          : n;
    const start = Math.max(0, n - count);
    const closes = asset.closes.slice(start);
    const volumes = asset.volumes.slice(start);
    const emaFull = ema(asset.closes, Math.min(20, Math.max(2, n)));
    const emaSlice = emaFull.slice(start);
    const rsiSlice = asset.rsiSeries.slice(start);
    const mFull = macd(asset.closes);
    return {
      closes,
      volumes,
      emaSlice,
      rsiSlice,
      macdLine: mFull.macd.slice(start),
      macdSig: mFull.signal.slice(start),
      macdHist: mFull.histogram.slice(start),
    };
  }, [asset, timeframe]);

  const { closes, volumes, emaSlice, rsiSlice, macdLine, macdSig, macdHist } = sliced;
  const W = 520;
  const H = compact ? 132 : 162;
  const plotW = showAiCone ? W * 0.84 : W - 12;
  const padY = 14;

  const projTarget = asset.price * (1 + asset.aiOutlook.projDeltaPct / 100);
  const projUpper = projTarget * (1 + 0.014);
  const projLower = projTarget * (1 - 0.014);

  const allVals = showAiCone
    ? [...closes, ...emaSlice, projUpper, projLower]
    : [...closes, ...emaSlice];
  const minP = Math.min(...allVals);
  const maxP = Math.max(...allVals);
  const spanP = Math.max(1e-6, maxP - minP);
  const yForPrice = (v: number) => H - padY - ((v - minP) / spanP) * (H - padY * 2);

  const pricePts = closes.map((v, i) => ({
    x: 4 + (i / Math.max(1, closes.length - 1)) * (plotW - 8),
    y: yForPrice(v),
  }));
  const emaPts = emaSlice.map((v, i) => ({
    x: 4 + (i / Math.max(1, emaSlice.length - 1)) * (plotW - 8),
    y: yForPrice(v),
  }));

  const pricePath = buildSmoothPath(pricePts);
  const emaPath = buildSmoothPath(emaPts);
  const areaPath =
    pricePts.length > 1
      ? `${pricePath} L ${pricePts[pricePts.length - 1].x.toFixed(1)} ${H - 2} L ${pricePts[0].x.toFixed(1)} ${H - 2} Z`
      : "";

  const lastPt = pricePts[pricePts.length - 1] ?? { x: plotW - 6, y: H / 2 };
  const projX = W - 12;
  const projY = yForPrice(projTarget);
  const projUpY = yForPrice(projUpper);
  const projLoY = yForPrice(projLower);
  const aiStroke =
    asset.aiOutlook.direction === "up"
      ? "var(--wm-chart-sage)"
      : asset.aiOutlook.direction === "down"
        ? "var(--wm-chart-orange)"
        : "var(--wm-chart-blue)";

  const maxVol = Math.max(1, ...volumes);
  const activeIdx = hoverIdx !== null && hoverIdx < closes.length ? hoverIdx : closes.length - 1;
  const activePrice = closes[activeIdx] ?? asset.price;
  const activeEma = emaSlice[activeIdx] ?? asset.ema20;
  const activeRsi = rsiSlice[activeIdx] ?? asset.rsi;
  const activePt = pricePts[activeIdx];

  const handlePointer = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const frac = clamp01((relX - 4) / Math.max(1, plotW - 8));
    setHoverIdx(Math.round(frac * Math.max(0, closes.length - 1)));
  };

  // RSI subchart geometry
  const rsiW = 240;
  const rsiH = 56;
  const rsiPts: Array<{ x: number; y: number }> = [];
  rsiSlice.forEach((v, i) => {
    if (v === null) return;
    rsiPts.push({
      x: 4 + (i / Math.max(1, rsiSlice.length - 1)) * (rsiW - 8),
      y: rsiH - 4 - (Math.max(0, Math.min(100, v)) / 100) * (rsiH - 8),
    });
  });
  const rsiPath = buildSmoothPath(rsiPts);
  const rsiColor =
    activeRsi >= 70
      ? "var(--wm-chart-orange)"
      : activeRsi <= 30
        ? "var(--wm-chart-sage)"
        : "var(--wm-chart-violet)";

  // MACD subchart geometry
  const macdW = 200;
  const macdH = 56;
  const macdVals = [...macdLine, ...macdSig, ...macdHist].filter(
    (v): v is number => v !== null && Number.isFinite(v),
  );
  const macdAbs = Math.max(1e-4, ...macdVals.map((v) => Math.abs(v)));
  const yForMacd = (v: number) => macdH / 2 - (v / macdAbs) * (macdH / 2 - 5);
  const macdLinePts = macdLine
    .map((v, i) =>
      v === null
        ? null
        : { x: 4 + (i / Math.max(1, macdLine.length - 1)) * (macdW - 8), y: yForMacd(v) },
    )
    .filter((p): p is { x: number; y: number } => p !== null);
  const macdSigPts = macdSig
    .map((v, i) =>
      v === null
        ? null
        : { x: 4 + (i / Math.max(1, macdSig.length - 1)) * (macdW - 8), y: yForMacd(v) },
    )
    .filter((p): p is { x: number; y: number } => p !== null);

  const dayPos = clamp01((asset.price - asset.dayLow) / Math.max(1e-6, asset.dayHigh - asset.dayLow)) * 100;
  const w52Pos = clamp01((asset.price - asset.w52Low) / Math.max(1e-6, asset.w52High - asset.w52Low)) * 100;
  const relVolPct = clamp01(asset.relVol / 2.4) * 100;

  return (
    <div data-radar-asset={asset.symbol}>
      <div className="wm-chart-head">
        <div>
          <div className="flex items-center gap-2 text-[12px] text-content/60">
            <span className="font-medium text-content/85">{asset.name}</span>
            <span className="rounded bg-content/10 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-content">
              {asset.symbol}
            </span>
            <span className="text-[10.5px] uppercase tracking-wider text-content/45">
              {asset.assetClass}
            </span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-baseline gap-2">
            <span className="wm-asset-price text-content">{fmtPrice(asset.price, asset.currency, asset.assetClass, asset.symbol)}</span>
            <span
              className={`font-mono text-[12.5px] font-semibold tabular-nums ${
                asset.changePct >= 0 ? "wm-up-text" : "wm-down-text"
              }`}
            >
              {asset.changePct >= 0 ? "▲" : "▼"} {fmtSignedPct(asset.changePct)}
            </span>
          </div>
        </div>
        <AiOutlookBadge outlook={asset.aiOutlook} />
      </div>

      <div className="wm-chart-toolbar">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="wm-tf-pills" role="group" aria-label="Chart timeframe">
            {(["24H", "7D", "30D"] as const).map((tf) => (
              <button
                key={tf}
                type="button"
                className="wm-tf-btn"
                aria-pressed={timeframe === tf}
                onClick={() => {
                  setTimeframe(tf);
                  setHoverIdx(null);
                }}
              >
                {tf}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`btn btn-ghost btn-xs${showAiCone ? " text-accent font-semibold bg-accent/10" : ""}`}
            aria-pressed={showAiCone}
            data-toggle-ai-outlook="true"
            onClick={() => setShowAiCone((prev) => !prev)}
          >
            AI Outlook {showAiCone ? "On" : "Off"}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[10.5px] text-content/60 tabular-nums">
          <span>EMA20 {fmtPrice(activeEma, asset.currency, asset.assetClass, asset.symbol)}</span>
          <span>RSI {activeRsi.toFixed(1)}</span>
          <span>MACD {asset.macdHist >= 0 ? "+" : ""}{asset.macdHist.toFixed(2)}</span>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <div className="wm-scaled-chart">
          {hoverIdx !== null ? (
            <div className="wm-hover-callout" data-chart-callout="true">
              <span className="font-semibold text-content">{fmtPrice(activePrice, asset.currency, asset.assetClass, asset.symbol)}</span>
              <span className="text-content/65">EMA {fmtPrice(activeEma, asset.currency, asset.assetClass, asset.symbol)}</span>
              <span className="text-content/65">RSI {activeRsi.toFixed(1)}</span>
            </div>
          ) : null}

          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="wm-chart-svg"
            role="img"
            aria-label={`${asset.name} price, EMA20, volume, and AI outlook chart`}
            onPointerMove={handlePointer}
            onPointerLeave={() => setHoverIdx(null)}
          >
            <defs>
              <linearGradient id={`priceGrad-${uid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--wm-chart-blue)" stopOpacity="0.28" />
                <stop offset="100%" stopColor="var(--wm-chart-blue)" stopOpacity="0.01" />
              </linearGradient>
              <linearGradient id={`aiConeGrad-${uid}`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor={aiStroke} stopOpacity="0.22" />
                <stop offset="100%" stopColor={aiStroke} stopOpacity="0.06" />
              </linearGradient>
            </defs>

            {[0.2, 0.5, 0.8].map((frac) => (
              <line
                key={frac}
                x1="0"
                x2={W}
                y1={(H * frac).toFixed(1)}
                y2={(H * frac).toFixed(1)}
                stroke="var(--wm-chart-grid)"
                strokeWidth="1"
              />
            ))}

            {volumes.map((vol, i) => {
              const barH = Math.max(2, (vol / maxVol) * (H * 0.2));
              const x = 4 + (i / Math.max(1, volumes.length - 1)) * (plotW - 8);
              const bw = Math.max(2, (plotW / Math.max(8, volumes.length)) * 0.55);
              return (
                <rect
                  key={`vol-${i}`}
                  x={(x - bw / 2).toFixed(1)}
                  y={(H - 2 - barH).toFixed(1)}
                  width={bw.toFixed(1)}
                  height={barH.toFixed(1)}
                  rx="1"
                  fill="var(--wm-chart-blue)"
                  opacity={hoverIdx === i ? 0.42 : 0.16}
                />
              );
            })}

            {areaPath ? <path d={areaPath} fill={`url(#priceGrad-${uid})`} /> : null}
            {emaPath ? (
              <path
                d={emaPath}
                fill="none"
                stroke="var(--wm-chart-violet)"
                strokeWidth="1.4"
                strokeDasharray="4 3"
                opacity="0.82"
              />
            ) : null}
            {pricePath ? (
              <path
                d={pricePath}
                fill="none"
                stroke="var(--wm-chart-blue)"
                strokeWidth="2.1"
                strokeLinecap="round"
              />
            ) : null}

            {showAiCone ? (
              <g data-ai-projection-cone="true">
                <polygon
                  points={`${lastPt.x.toFixed(1)},${lastPt.y.toFixed(1)} ${projX.toFixed(1)},${projUpY.toFixed(1)} ${projX.toFixed(1)},${projLoY.toFixed(1)}`}
                  fill={`url(#aiConeGrad-${uid})`}
                />
                <line
                  x1={lastPt.x.toFixed(1)}
                  y1={lastPt.y.toFixed(1)}
                  x2={projX.toFixed(1)}
                  y2={projY.toFixed(1)}
                  stroke={aiStroke}
                  strokeWidth="1.8"
                  strokeDasharray="4 3"
                />
                <circle cx={projX.toFixed(1)} cy={projY.toFixed(1)} r="3.2" fill={aiStroke} />
              </g>
            ) : null}

            {activePt ? (
              <g>
                {hoverIdx !== null ? (
                  <line
                    x1={activePt.x.toFixed(1)}
                    x2={activePt.x.toFixed(1)}
                    y1="4"
                    y2={H - 2}
                    stroke="color-mix(in srgb, var(--color-content) 28%, transparent)"
                    strokeWidth="1"
                    strokeDasharray="2 2"
                  />
                ) : null}
                <circle
                  cx={activePt.x.toFixed(1)}
                  cy={activePt.y.toFixed(1)}
                  r="4"
                  fill="var(--wm-chart-blue)"
                  stroke="var(--color-content)"
                  strokeWidth="1.5"
                />
              </g>
            ) : null}
          </svg>

          <span className="wm-scale-tick wm-tick-top">{fmtPrice(maxP, asset.currency, asset.assetClass, asset.symbol)}</span>
          <span className="wm-scale-tick wm-tick-mid">{fmtPrice((maxP + minP) / 2, asset.currency, asset.assetClass, asset.symbol)}</span>
          <span className="wm-scale-tick wm-tick-bot">{fmtPrice(minP, asset.currency, asset.assetClass, asset.symbol)}</span>
        </div>

        <div className="wm-subcharts-grid">
          <div className="wm-subchart-card">
            <div className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.04em] text-content/55">
              <span>RSI (14)</span>
              <span className="font-mono tabular-nums" style={{ color: rsiColor }}>
                {activeRsi.toFixed(1)}{" "}
                {activeRsi >= 70 ? "Overbought" : activeRsi <= 30 ? "Oversold" : "Balanced"}
              </span>
            </div>
            <div className="flex items-center gap-2.5">
              <svg viewBox={`0 0 ${rsiW} ${rsiH}`} className="block h-[54px] min-w-0 flex-1 overflow-hidden">
                <rect x="0" y={rsiH * 0.3} width={rsiW} height={rsiH * 0.4} fill="var(--wm-chart-grid)" opacity="0.5" />
                <line x1="0" x2={rsiW} y1={rsiH * 0.3} y2={rsiH * 0.3} stroke="var(--wm-chart-orange)" strokeWidth="0.9" strokeDasharray="3 3" opacity="0.6" />
                <line x1="0" x2={rsiW} y1={rsiH * 0.7} y2={rsiH * 0.7} stroke="var(--wm-chart-sage)" strokeWidth="0.9" strokeDasharray="3 3" opacity="0.6" />
                {rsiPath ? (
                  <path d={rsiPath} fill="none" stroke={rsiColor} strokeWidth="1.8" strokeLinecap="round" />
                ) : null}
              </svg>
              <svg viewBox="0 0 46 30" width="46" height="30" className="shrink-0" aria-hidden="true">
                <path d="M 5 26 A 18 18 0 0 1 41 26" fill="none" stroke="var(--wm-chart-grid)" strokeWidth="4" strokeLinecap="round" />
                <path
                  d="M 5 26 A 18 18 0 0 1 41 26"
                  fill="none"
                  stroke={rsiColor}
                  strokeWidth="4"
                  strokeLinecap="round"
                  strokeDasharray={`${Math.round((Math.max(0, Math.min(100, activeRsi)) / 100) * 56.5)} 60`}
                />
                <text x="23" y="25" textAnchor="middle" fill="var(--color-content)" fontSize="9" fontWeight="700">
                  {Math.round(activeRsi)}
                </text>
              </svg>
            </div>
          </div>

          <div className="wm-subchart-card">
            <div className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.04em] text-content/55">
              <span>MACD (12,26,9)</span>
              <span
                className={`font-mono tabular-nums ${
                  asset.macdHist >= 0 ? "wm-up-text" : "wm-down-text"
                }`}
              >
                {asset.macdHist >= 0 ? "+" : ""}{asset.macdHist.toFixed(2)}
              </span>
            </div>
            <svg viewBox={`0 0 ${macdW} ${macdH}`} className="block h-[54px] w-full overflow-hidden">
              <line x1="0" x2={macdW} y1={macdH / 2} y2={macdH / 2} stroke="var(--wm-chart-grid)" strokeWidth="1" />
              {macdHist.map((h, i) => {
                if (h === null) return null;
                const x = 4 + (i / Math.max(1, macdHist.length - 1)) * (macdW - 8);
                const y = yForMacd(h);
                const top = Math.min(macdH / 2, y);
                const bh = Math.max(1.5, Math.abs(macdH / 2 - y));
                return (
                  <rect
                    key={`mh-${i}`}
                    x={(x - 1.5).toFixed(1)}
                    y={top.toFixed(1)}
                    width="3"
                    height={bh.toFixed(1)}
                    rx="1"
                    fill={h >= 0 ? "var(--wm-chart-sage)" : "var(--wm-chart-orange)"}
                    opacity="0.65"
                  />
                );
              })}
              {macdLinePts.length > 1 ? (
                <path d={buildSmoothPath(macdLinePts)} fill="none" stroke="var(--wm-chart-blue)" strokeWidth="1.4" />
              ) : null}
              {macdSigPts.length > 1 ? (
                <path d={buildSmoothPath(macdSigPts)} fill="none" stroke="var(--wm-chart-orange)" strokeWidth="1.2" opacity="0.8" />
              ) : null}
            </svg>
          </div>
        </div>
      </div>

      <div className="wm-levels-grid">
        <div className="wm-level-track-card">
          <div className="mb-1 flex justify-between text-[10px] text-content/55">
            <span>Day Range</span>
            <span className="font-mono text-content/80">{Math.round(dayPos)}%</span>
          </div>
          <div className="wm-range-track">
            <div className="wm-range-fill" style={{ width: `${dayPos}%` }} />
            <div className="wm-range-pin" style={{ left: `${dayPos}%` }} />
          </div>
          <div className="mt-1 flex justify-between font-mono text-[9.5px] text-content/55 tabular-nums">
            <span>{fmtPrice(asset.dayLow, asset.currency, asset.assetClass, asset.symbol)}</span>
            <span>{fmtPrice(asset.dayHigh, asset.currency, asset.assetClass, asset.symbol)}</span>
          </div>
        </div>

        <div className="wm-level-track-card">
          <div className="mb-1 flex justify-between text-[10px] text-content/55">
            <span>52W Position</span>
            <span className="font-mono text-content/80">{Math.round(w52Pos)}%</span>
          </div>
          <div className="wm-range-track">
            <div className="wm-range-fill" style={{ width: `${w52Pos}%` }} />
            <div className="wm-range-pin" style={{ left: `${w52Pos}%` }} />
          </div>
          <div className="mt-1 flex justify-between font-mono text-[9.5px] text-content/55 tabular-nums">
            <span>{fmtPrice(asset.w52Low, asset.currency, asset.assetClass, asset.symbol)}</span>
            <span>{fmtPrice(asset.w52High, asset.currency, asset.assetClass, asset.symbol)}</span>
          </div>
        </div>

        <div className="wm-level-track-card">
          <div className="mb-1 flex justify-between text-[10px] text-content/55">
            <span>Rel. Volume</span>
            <span className="font-mono text-content/80">{asset.relVol.toFixed(2)}x</span>
          </div>
          <div className="wm-range-track">
            <div className="wm-range-fill" style={{ width: `${relVolPct}%` }} />
            <div className="wm-range-pin" style={{ left: `${relVolPct}%` }} />
          </div>
          <div className="mt-1 flex justify-between font-mono text-[9.5px] text-content/55 tabular-nums">
            <span>Quiet</span>
            <span>Surge</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export function RadarChartBox({
  assets,
  embedded = false,
  embeddedFirst = false,
}: RadarChartBoxProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  if (assets.length === 0) return null;

  const useTabs = assets.length >= 3;
  const safeIndex = Math.min(selectedIndex, assets.length - 1);
  const boxClass = embedded
    ? `wm-radar-box is-embedded${embeddedFirst ? " is-embedded-first" : ""}`
    : "wm-radar-box liquid-glass";

  return (
    <section
      className={boxClass}
      aria-label="Market charts and AI outlook"
      data-radar-chart-box="true"
      data-radar-tabbed={useTabs ? "true" : "false"}
      data-embedded={embedded ? "true" : "false"}
    >
      {useTabs ? (
        <>
          <div
            className="wm-asset-tabs-bar"
            role="tablist"
            aria-label="Tracked market charts"
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") {
                e.preventDefault();
                setSelectedIndex((prev) => (prev + 1) % assets.length);
              } else if (e.key === "ArrowLeft") {
                e.preventDefault();
                setSelectedIndex((prev) => (prev - 1 + assets.length) % assets.length);
              }
            }}
          >
            {assets.map((asset, idx) => {
              const selected = idx === safeIndex;
              const up = asset.changePct >= 0;
              const dirCls =
                asset.aiOutlook.direction === "up"
                  ? "wm-dir-pill wm-dir-up"
                  : asset.aiOutlook.direction === "down"
                    ? "wm-dir-pill wm-dir-down"
                    : "wm-dir-pill wm-dir-neutral";
              return (
                <button
                  key={asset.symbol}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className="wm-asset-tab"
                  data-radar-tab={asset.symbol}
                  onClick={() => setSelectedIndex(idx)}
                >
                  <MiniSparkline closes={asset.closes} up={up} />
                  <span className="font-semibold tracking-tight">{asset.symbol}</span>
                  <span className={`font-mono text-[11px] tabular-nums ${up ? "wm-up-text" : "wm-down-text"}`}>
                    {fmtSignedPct(asset.changePct)}
                  </span>
                  <span className={dirCls}>
                    {asset.aiOutlook.direction === "up"
                      ? "▲ UP"
                      : asset.aiOutlook.direction === "down"
                        ? "▼ DN"
                        : "• FLAT"}
                  </span>
                </button>
              );
            })}
          </div>
          <SingleAssetChart asset={assets[safeIndex]} />
        </>
      ) : assets.length === 2 ? (
        <div className="wm-two-asset-stack">
          {assets.map((asset) => (
            <div key={asset.symbol} className="wm-two-asset-item">
              <SingleAssetChart asset={asset} compact />
            </div>
          ))}
        </div>
      ) : (
        <SingleAssetChart asset={assets[0]} />
      )}
    </section>
  );
}
