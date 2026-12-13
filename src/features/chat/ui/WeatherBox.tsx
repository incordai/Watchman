// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState } from "react";
import type { WeatherCardData } from "../model/chatCardsData";

export interface WeatherBoxProps {
  weather: WeatherCardData;
  /** Render seamlessly inside an existing card without creating a second nested box. */
  embedded?: boolean;
  /** Omit top divider when this embedded section is the first block in its container. */
  embeddedFirst?: boolean;
}

function WeatherGlyph({ condition }: { condition: string }) {
  const low = condition.toLowerCase();
  if (/rain|drizzle|storm|shower/.test(low)) {
    return (
      <svg width="34" height="34" viewBox="0 0 36 36" fill="none" aria-hidden="true">
        <path
          d="M11 21h14a5 5 0 0 0 .8-9.9A7 7 0 0 0 12.2 9.8 5.5 5.5 0 0 0 11 21Z"
          fill="currentColor"
          opacity="0.22"
          stroke="currentColor"
          strokeWidth="1.6"
        />
        <line x1="13" y1="25" x2="11.5" y2="30" stroke="var(--wm-chart-blue)" strokeWidth="1.8" strokeLinecap="round" />
        <line x1="18.5" y1="25" x2="17" y2="30" stroke="var(--wm-chart-blue)" strokeWidth="1.8" strokeLinecap="round" />
        <line x1="24" y1="25" x2="22.5" y2="30" stroke="var(--wm-chart-blue)" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  if (/cloud|overcast|fog|haze/.test(low)) {
    return (
      <svg width="34" height="34" viewBox="0 0 36 36" fill="none" aria-hidden="true">
        <circle cx="15" cy="14" r="5" fill="#fbbf24" opacity="0.9" />
        <path
          d="M12 25h13.5a4.5 4.5 0 0 0 .6-8.95A6.2 6.2 0 0 0 14 14.8 4.8 4.8 0 0 0 12 25Z"
          fill="currentColor"
          opacity="0.2"
          stroke="currentColor"
          strokeWidth="1.5"
        />
      </svg>
    );
  }
  return (
    <svg width="34" height="34" viewBox="0 0 36 36" fill="none" aria-hidden="true">
      <circle cx="18" cy="18" r="7" fill="#fbbf24" />
      <g stroke="#fbbf24" strokeWidth="1.8" strokeLinecap="round">
        <line x1="18" y1="4" x2="18" y2="7.5" />
        <line x1="18" y1="28.5" x2="18" y2="32" />
        <line x1="4" y1="18" x2="7.5" y2="18" />
        <line x1="28.5" y1="18" x2="32" y2="18" />
        <line x1="8.2" y1="8.2" x2="10.8" y2="10.8" />
        <line x1="25.2" y1="25.2" x2="27.8" y2="27.8" />
        <line x1="27.8" y1="8.2" x2="25.2" y2="10.8" />
        <line x1="10.8" y1="25.2" x2="8.2" y2="27.8" />
      </g>
    </svg>
  );
}

function buildSmoothCurve(pts: Array<{ x: number; y: number }>): string {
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

export function WeatherBox({
  weather,
  embedded = false,
  embeddedFirst = false,
}: WeatherBoxProps) {
  const [selectedIdx, setSelectedIdx] = useState<number>(0);
  const hours = weather.hourly.slice(0, 6);
  const activeHour = hours[selectedIdx] ?? hours[0];

  const temps = hours.map((h) => h.temp);
  const minT = Math.min(...temps) - 2;
  const maxT = Math.max(...temps) + 2;
  const spanT = Math.max(1, maxT - minT);

  const W = 280;
  const H = 64;
  const pts = hours.map((h, i) => ({
    x: 14 + (i / Math.max(1, hours.length - 1)) * (W - 28),
    y: H - 14 - ((h.temp - minT) / spanT) * (H - 26),
    rainH: (Math.max(0, Math.min(100, h.rain)) / 100) * 16,
  }));

  const linePath = buildSmoothCurve(pts);
  const areaPath =
    pts.length > 1
      ? `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${H - 6} L ${pts[0].x.toFixed(1)} ${H - 6} Z`
      : "";

  const uvLabel =
    weather.uvIndex >= 8
      ? "Very High"
      : weather.uvIndex >= 6
        ? "High"
        : weather.uvIndex >= 3
          ? "Moderate"
          : "Low";
  const uvPct = Math.min(100, Math.round((weather.uvIndex / 11) * 100));

  const boxClass = embedded
    ? `wm-weather-box is-embedded${embeddedFirst ? " is-embedded-first" : ""}`
    : "wm-weather-box liquid-glass";

  return (
    <section
      className={boxClass}
      aria-label={`Weather in ${weather.location}`}
      data-weather-box="true"
      data-embedded={embedded ? "true" : "false"}
    >
      <div className="mb-2 flex min-w-0 flex-wrap items-center justify-between gap-2">
        <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-[11px] font-medium text-content/85">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0 text-accent" aria-hidden="true">
            <path d="M12 21s-6-5.4-6-10a6 6 0 1 1 12 0c0 4.6-6 10-6 10Z" />
            <circle cx="12" cy="11" r="2.2" />
          </svg>
          <span className="truncate">{weather.location}</span>
        </span>
        {weather.localTime ? (
          <span className="shrink-0 font-mono text-[10.5px] text-content/55 tabular-nums">
            Local {weather.localTime}
          </span>
        ) : null}
      </div>

      <div className="mb-2.5 flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <WeatherGlyph condition={weather.condition} />
          <div className="min-w-0">
            <div className="text-[26px] font-semibold leading-none tracking-tight text-content tabular-nums">
              {weather.tempC}°C
            </div>
            <div className="mt-1 truncate text-[11.5px] text-content/65">
              {weather.condition} · Feels {weather.feelsLikeC}°C
            </div>
          </div>
        </div>
        <div className="min-w-0 text-right font-mono text-[11px] text-content/60 tabular-nums">
          <div>H {weather.hiC}° · L {weather.loC}°</div>
          {activeHour ? (
            <div className="mt-0.5 text-[10.5px] text-[var(--wm-chart-blue)]">
              {activeHour.label}: {activeHour.temp}°C · {activeHour.rain}% rain
            </div>
          ) : null}
        </div>
      </div>

      {hours.length > 0 ? (
        <div className="wm-weather-curve-wrap">
          <div className="mb-1 flex items-center justify-between gap-2 text-[10px] text-content/55">
            <span>Next 18h Temp &amp; Rain</span>
            <span className="font-mono tabular-nums">
              Peak {Math.max(...hours.map((h) => h.rain))}% rain
            </span>
          </div>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="block h-[58px] w-full overflow-hidden"
            role="img"
            aria-label="Hourly temperature and precipitation forecast"
          >
            <defs>
              <linearGradient id="wmWeatherGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--wm-chart-orange)" stopOpacity="0.30" />
                <stop offset="100%" stopColor="var(--wm-chart-orange)" stopOpacity="0.02" />
              </linearGradient>
            </defs>
            {pts.map((p, idx) => (
              <rect
                key={`rain-${idx}`}
                x={p.x - 4}
                y={H - 6 - p.rainH}
                width="8"
                height={Math.max(1.5, p.rainH)}
                rx="2"
                fill="var(--wm-chart-blue)"
                opacity={idx === selectedIdx ? 0.52 : 0.25}
              />
            ))}
            {areaPath ? <path d={areaPath} fill="url(#wmWeatherGrad)" /> : null}
            {linePath ? (
              <path
                d={linePath}
                fill="none"
                stroke="var(--wm-chart-orange)"
                strokeWidth="2"
                strokeLinecap="round"
              />
            ) : null}
            {pts.map((p, idx) => (
              <circle
                key={`dot-${idx}`}
                cx={p.x}
                cy={p.y}
                r={idx === selectedIdx ? 4 : 2.6}
                fill={idx === selectedIdx ? "var(--wm-chart-orange)" : "var(--color-content)"}
                stroke="var(--color-background)"
                strokeWidth="1.2"
                style={{ cursor: "pointer" }}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => setSelectedIdx(idx)}
              />
            ))}
          </svg>
          <div className="wm-weather-hours">
            {hours.map((h, idx) => (
              <button
                key={`${h.label}-${idx}`}
                type="button"
                className={`min-w-0 truncate rounded px-0.5 py-0.5 transition-colors ${
                  idx === selectedIdx ? "bg-content/10 text-content font-semibold" : "hover:text-content"
                }`}
                onClick={() => setSelectedIdx(idx)}
              >
                <div>{h.label}</div>
                <div className="font-mono text-content/85">{h.temp}°</div>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="wm-weather-gauges">
        <div className="wm-w-gauge">
          <div className="text-[10px] text-content/55">Humidity</div>
          <div className="my-0.5 font-mono text-[12px] font-semibold tabular-nums text-content">
            {weather.humidityPct}%
          </div>
          <div className="wm-mini-bar">
            <span style={{ width: `${weather.humidityPct}%`, background: "var(--wm-chart-blue)" }} />
          </div>
        </div>
        <div className="wm-w-gauge">
          <div className="text-[10px] text-content/55">Wind</div>
          <div className="my-0.5 font-mono text-[12px] font-semibold tabular-nums text-content">
            {weather.windKmph} km/h
          </div>
          <div className="wm-mini-bar">
            <span
              style={{
                width: `${Math.min(100, Math.round((weather.windKmph / 50) * 100))}%`,
                background: "var(--wm-chart-sage)",
              }}
            />
          </div>
        </div>
        <div className="wm-w-gauge">
          <div className="text-[10px] text-content/55">UV Index</div>
          <div className="my-0.5 font-mono text-[12px] font-semibold tabular-nums text-content">
            {weather.uvIndex} · {uvLabel}
          </div>
          <div className="wm-mini-bar">
            <span style={{ width: `${uvPct}%`, background: "var(--wm-chart-orange)" }} />
          </div>
        </div>
      </div>
    </section>
  );
}
