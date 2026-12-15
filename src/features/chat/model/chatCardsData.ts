// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ema, macd, rsi } from "../../browser/model/marketData";
import type { ChatNews } from "./chatNews";
import type { ActivityCard, LiveSystemContext, LiveSystemWeather } from "./inagentClient";

export type AiDirection = "up" | "down" | "neutral";

export interface AiOutlook {
  direction: AiDirection;
  label: string;
  confidence: number;
  bullPct: number;
  neutralPct: number;
  bearPct: number;
  projDeltaPct: number;
  signals: string[];
}

export interface RadarChartAsset {
  symbol: string;
  name: string;
  assetClass: string;
  currency?: string;
  price: number;
  changePct: number;
  rsi: number;
  ema20: number;
  macd: number;
  macdSignal: number;
  macdHist: number;
  dayLow: number;
  dayHigh: number;
  w52Low: number;
  w52High: number;
  relVol: number;
  closes: number[];
  volumes: number[];
  rsiSeries: Array<number | null>;
  aiOutlook: AiOutlook;
  sourceUrl?: string;
}

export type NewsSentiment = "positive" | "caution" | "neutral";

export interface NewsQaItem {
  q: string;
  a: string;
}

export interface NewsCardItem {
  id: string;
  category: string;
  source: string;
  title: string;
  why: string;
  summary?: string;
  whyItHappened?: string;
  whatItMeans?: string;
  qa?: NewsQaItem[];
  comments?: string[];
  sentiment: NewsSentiment;
  topic: string;
  timeLabel: string;
  url?: string;
  imageUrl?: string;
}

export interface WeatherHourPoint {
  label: string;
  temp: number;
  rain: number;
}

export interface WeatherCardData {
  location: string;
  localTime?: string;
  tempC: number;
  feelsLikeC: number;
  condition: string;
  humidityPct: number;
  windKmph: number;
  hiC: number;
  loC: number;
  uvIndex: number;
  hourly: WeatherHourPoint[];
}

export type TodayChannelKey = "all" | "email" | "whatsapp" | "x" | "calendar";

export interface TodayChannelCounts {
  email: number;
  whatsapp: number;
  x: number;
  calendar: number;
  pending: {
    email: number;
    whatsapp: number;
    x: number;
    calendar: number;
  };
}

export interface DocCardItem {
  id: string;
  kind: "sec" | "pdf" | "doc";
  docType: string;
  title: string;
  source: string;
  dateLabel?: string;
  url?: string;
}

export interface ChatVisualPayload {
  charts?: RadarChartAsset[];
  weather?: WeatherCardData;
  news?: NewsCardItem[];
  docs?: DocCardItem[];
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const cleaned = v.replace(/[$,%\s,]/g, "");
    const n = Number(cleaned);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function asStr(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) || 1;
}

function synthesizeSeries(
  seedKey: string,
  targetPrice: number,
  changePct: number,
  dayLow: number,
  dayHigh: number,
  count = 48,
): { closes: number[]; volumes: number[] } {
  const safePrice = targetPrice > 0 ? targetPrice : 100;
  const startPrice = safePrice / (1 + Math.max(-0.45, Math.min(0.8, changePct / 100)));
  const span = Math.max(Math.abs(dayHigh - dayLow), safePrice * 0.025);
  let state = hashSeed(seedKey);
  const nextRand = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0xffffffff;
  };

  const closes: number[] = [];
  const volumes: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = count <= 1 ? 1 : i / (count - 1);
    const wave =
      Math.sin(t * Math.PI * 3.1 + (state % 7)) * span * 0.24 +
      Math.cos(t * Math.PI * 6.4) * span * 0.1 +
      (nextRand() - 0.5) * span * 0.18;
    const envelope = Math.sin(t * Math.PI);
    const val = i === count - 1
      ? safePrice
      : Math.max(safePrice * 0.2, startPrice + (safePrice - startPrice) * t + wave * envelope);
    closes.push(Number(val.toFixed(safePrice < 10 ? 4 : 2)));
    const volBase = 100 + Math.abs(Math.sin(t * Math.PI * 4)) * 90 + nextRand() * 75;
    volumes.push(Math.round(volBase * (i === count - 1 ? 1.25 : 1)));
  }
  return { closes, volumes };
}

export function computeAiOutlookFromSeries(
  closes: number[],
  overrideRsi?: number | null,
  overrideMacdHist?: number | null,
  overrideEma20?: number | null,
): AiOutlook {
  const last = closes[closes.length - 1] ?? 100;
  const emaArr = ema(closes, Math.min(20, Math.max(2, closes.length)));
  const emaVal = overrideEma20 ?? emaArr[emaArr.length - 1] ?? last;
  const rsiArr = rsi(closes, 14);
  const lastRsi = overrideRsi ?? ([...rsiArr].reverse().find((v) => v !== null) ?? 50);
  const m = macd(closes);
  const lastMacd = m.macd[m.macd.length - 1] ?? 0;
  const lastSig = m.signal[m.signal.length - 1] ?? 0;
  const lastHist = overrideMacdHist ?? (m.histogram[m.histogram.length - 1] ?? 0);

  let score = 0;
  const signals: string[] = [];

  if (last > emaVal * 1.002) {
    score += 22;
    signals.push("Price > EMA20");
  } else if (last < emaVal * 0.998) {
    score -= 22;
    signals.push("Below EMA20");
  }

  if (lastRsi >= 55 && lastRsi < 72) {
    score += 18;
    signals.push(`RSI ${lastRsi.toFixed(1)}`);
  } else if (lastRsi >= 72) {
    score += 8;
    signals.push(`RSI ${lastRsi.toFixed(1)} Hot`);
  } else if (lastRsi <= 45 && lastRsi > 28) {
    score -= 18;
    signals.push(`RSI ${lastRsi.toFixed(1)}`);
  } else if (lastRsi <= 28) {
    score -= 8;
    signals.push(`RSI ${lastRsi.toFixed(1)} Low`);
  }

  if (lastMacd > lastSig && lastHist >= 0) {
    score += 20;
    signals.push("MACD +Cross");
  } else if (lastMacd < lastSig && lastHist <= 0) {
    score -= 20;
    signals.push("MACD < Signal");
  }

  if (closes.length >= 6) {
    const base = closes[closes.length - 6];
    if (base > 0) {
      const slope = (last - base) / base;
      if (slope > 0.01) score += 10;
      else if (slope < -0.01) score -= 10;
    }
  }

  if (signals.length === 0) signals.push("Range Bound");

  const direction: AiDirection = score >= 14 ? "up" : score <= -14 ? "down" : "neutral";
  const label =
    direction === "up"
      ? "AI Thinks: Up"
      : direction === "down"
        ? "AI Thinks: Down"
        : "AI Thinks: Neutral";
  const confidence = Math.max(50, Math.min(92, Math.round(52 + Math.min(70, Math.abs(score)) * 0.55)));
  let bullPct = 34;
  let neutralPct = 34;
  let bearPct = 32;
  if (direction === "up") {
    bullPct = confidence;
    neutralPct = Math.max(8, Math.floor((100 - bullPct) / 2));
    bearPct = Math.max(0, 100 - bullPct - neutralPct);
  } else if (direction === "down") {
    bearPct = confidence;
    neutralPct = Math.max(8, Math.floor((100 - bearPct) / 2));
    bullPct = Math.max(0, 100 - bearPct - neutralPct);
  }
  const deltaMag = Number((1.6 + (confidence - 50) * 0.09).toFixed(1));
  const projDeltaPct = direction === "up" ? deltaMag : direction === "down" ? -deltaMag : 0.4;

  return {
    direction,
    label,
    confidence,
    bullPct,
    neutralPct,
    bearPct,
    projDeltaPct,
    signals,
  };
}

function normalizeAiOutlook(raw: unknown, fallback: AiOutlook): AiOutlook {
  const obj = asRecord(raw);
  const dirRaw = asStr(obj.direction).toLowerCase();
  if (dirRaw !== "up" && dirRaw !== "down" && dirRaw !== "neutral") {
    return fallback;
  }
  const direction: AiDirection = dirRaw;
  const confidence = Math.max(50, Math.min(99, Math.round(asNum(obj.confidence) ?? fallback.confidence)));
  const bullPct = Math.round(asNum(obj.bull_pct ?? obj.bullPct) ?? fallback.bullPct);
  const neutralPct = Math.round(asNum(obj.neutral_pct ?? obj.neutralPct) ?? fallback.neutralPct);
  const bearPct = Math.round(asNum(obj.bear_pct ?? obj.bearPct) ?? fallback.bearPct);
  const projDeltaPct = asNum(obj.proj_delta_pct ?? obj.projDeltaPct) ?? fallback.projDeltaPct;
  const signals = Array.isArray(obj.signals)
    ? obj.signals.filter((s): s is string => typeof s === "string" && s.trim().length > 0).slice(0, 4)
    : fallback.signals;
  return {
    direction,
    label:
      asStr(obj.label) ||
      (direction === "up"
        ? "AI Thinks: Up"
        : direction === "down"
          ? "AI Thinks: Down"
          : "AI Thinks: Neutral"),
    confidence,
    bullPct,
    neutralPct,
    bearPct,
    projDeltaPct,
    signals: signals.length > 0 ? signals : fallback.signals,
  };
}

export function hydrateChartAsset(raw: Record<string, unknown>): RadarChartAsset | null {
  const symbol = (asStr(raw.symbol) || asStr(raw.ticker) || asStr(raw.name)).toUpperCase();
  if (!symbol) return null;
  const name = asStr(raw.name) || symbol;
  const assetClass = asStr(raw.asset_class ?? raw.assetClass) || "market";

  const rawCloses = Array.isArray(raw.closes)
    ? raw.closes.map(asNum).filter((n): n is number => n !== null && n > 0)
    : [];
  const price =
    asNum(raw.price ?? raw.close) ??
    (rawCloses.length > 0 ? rawCloses[rawCloses.length - 1] : null);
  if (price === null || price <= 0) return null;

  const changePct =
    asNum(raw.change_pct ?? raw.changePct ?? raw.change_24h_pct) ??
    (rawCloses.length >= 2 && rawCloses[0] > 0
      ? Number((((price - rawCloses[0]) / rawCloses[0]) * 100).toFixed(2))
      : 0);

  const dayLow = asNum(raw.day_low ?? raw.dayLow) ?? Number((price * 0.975).toFixed(2));
  const dayHigh = asNum(raw.day_high ?? raw.dayHigh) ?? Number((price * 1.022).toFixed(2));
  const w52Low = asNum(raw.w52_low ?? raw.fifty_two_week_low ?? raw.w52Low) ?? Number((price * 0.62).toFixed(2));
  const w52High = asNum(raw.w52_high ?? raw.fifty_two_week_high ?? raw.w52High) ?? Number((price * 1.24).toFixed(2));

  let closes = rawCloses;
  let volumes = Array.isArray(raw.volumes)
    ? raw.volumes.map((v) => asNum(v) ?? 0)
    : [];
  if (closes.length < 12) {
    const synth = synthesizeSeries(`${symbol}:${price.toFixed(2)}`, price, changePct, dayLow, dayHigh, 48);
    closes = synth.closes;
    volumes = synth.volumes;
  } else if (volumes.length !== closes.length) {
    volumes = closes.map((_, i) => Math.round(100 + Math.abs(Math.sin(i * 0.7)) * 90));
  }

  const rsiRawArr = raw.rsi_series ?? raw.rsiSeries;
  const rawRsiSeries: Array<number | null> = Array.isArray(rsiRawArr)
    ? (rsiRawArr as unknown[]).map((v) => asNum(v))
    : [];
  const rsiSeries =
    rawRsiSeries.length === closes.length && rawRsiSeries.some((v) => v !== null)
      ? rawRsiSeries
      : rsi(closes, 14);

  const emaArr = ema(closes, Math.min(20, Math.max(2, closes.length)));
  const ema20Val = asNum(raw.ema20 ?? raw.ema_20) ?? emaArr[emaArr.length - 1] ?? price;
  const rsiVal =
    asNum(raw.rsi ?? raw.rsi_14) ??
    ([...rsiSeries].reverse().find((v) => v !== null) ?? 50);
  const m = macd(closes);
  const macdVal = asNum(raw.macd) ?? (m.macd[m.macd.length - 1] ?? 0);
  const macdSigVal = asNum(raw.macd_signal ?? raw.macdSignal) ?? (m.signal[m.signal.length - 1] ?? 0);
  const macdHistVal = asNum(raw.macd_hist ?? raw.macdHist) ?? (m.histogram[m.histogram.length - 1] ?? 0);

  const avgVol = volumes.reduce((acc, v) => acc + v, 0) / Math.max(1, volumes.length);
  const lastVol = volumes[volumes.length - 1] ?? avgVol;
  const relVol = asNum(raw.rel_vol ?? raw.relVol) ?? Number((avgVol > 0 ? lastVol / avgVol : 1).toFixed(2));

  const computedOutlook = computeAiOutlookFromSeries(closes, rsiVal, macdHistVal, ema20Val);
  const aiOutlook = normalizeAiOutlook(raw.ai_outlook ?? raw.aiOutlook, computedOutlook);

  const currencyRaw = asStr(raw.currency).trim();
  const currency =
    currencyRaw === "GBp"
      ? "GBp"
      : currencyRaw.toUpperCase() ||
        (symbol.endsWith(".NS") || symbol.endsWith(".BO") || symbol === "^NSEI" || symbol === "^BSESN"
          ? "INR"
          : symbol.endsWith(".L")
            ? "GBp"
            : symbol.endsWith(".T")
              ? "JPY"
              : symbol.endsWith(".HK")
                ? "HKD"
                : symbol.endsWith(".DE") || symbol.endsWith(".PA")
                  ? "EUR"
                  : "USD");

  return {
    symbol,
    name,
    assetClass,
    currency,
    price,
    changePct: Number(changePct.toFixed(2)),
    rsi: Number(rsiVal.toFixed(1)),
    ema20: Number(ema20Val.toFixed(price < 10 ? 4 : 2)),
    macd: Number(macdVal.toFixed(3)),
    macdSignal: Number(macdSigVal.toFixed(3)),
    macdHist: Number(macdHistVal.toFixed(3)),
    dayLow,
    dayHigh,
    w52Low,
    w52High,
    relVol: Math.max(0.2, Math.min(4.5, relVol)),
    closes,
    volumes,
    rsiSeries,
    aiOutlook,
    sourceUrl: asStr(raw.source_url ?? raw.sourceUrl) || undefined,
  };
}

const KNOWN_ASSET_NAMES: Record<string, { symbol: string; name: string; assetClass: string }> = {
  bitcoin: { symbol: "BTC", name: "Bitcoin", assetClass: "crypto" },
  btc: { symbol: "BTC", name: "Bitcoin", assetClass: "crypto" },
  ethereum: { symbol: "ETH", name: "Ethereum", assetClass: "crypto" },
  eth: { symbol: "ETH", name: "Ethereum", assetClass: "crypto" },
  solana: { symbol: "SOL", name: "Solana", assetClass: "crypto" },
  sol: { symbol: "SOL", name: "Solana", assetClass: "crypto" },
  nvidia: { symbol: "NVDA", name: "NVIDIA", assetClass: "equity" },
  nvda: { symbol: "NVDA", name: "NVIDIA", assetClass: "equity" },
  apple: { symbol: "AAPL", name: "Apple", assetClass: "equity" },
  aapl: { symbol: "AAPL", name: "Apple", assetClass: "equity" },
  tesla: { symbol: "TSLA", name: "Tesla", assetClass: "equity" },
  tsla: { symbol: "TSLA", name: "Tesla", assetClass: "equity" },
  microsoft: { symbol: "MSFT", name: "Microsoft", assetClass: "equity" },
  msft: { symbol: "MSFT", name: "Microsoft", assetClass: "equity" },
  gold: { symbol: "XAU", name: "Gold", assetClass: "commodity" },
  spy: { symbol: "SPY", name: "S&P 500 ETF", assetClass: "equity" },
};

const FALLBACK_MIN_REALISTIC_PRICE: Record<string, number> = {
  BTC: 1000,
  ETH: 50,
  XAU: 500,
};

function parseChartLineFallback(line: string): RadarChartAsset | null {
  const clean = line.replace(/^[•\-*\s]+/, "").trim();
  if (!clean) return null;

  // Reject dollar figures that are news magnitudes like "$2B", "$2M", "$2.4 billion", "$500K" —
  // those are headlines (e.g. "Bitcoin ETFs saw $2B inflows"), NEVER an asset quote!
  const priceMatch =
    clean.match(/\$\s*([0-9][0-9,]*(?:\.[0-9]+)?)(?!\s*(?:[kmbKtT]\b|bn\b|mn\b|thousand|million|billion|trillion))/i) ||
    clean.match(/(?:trading at|close=|price[:\s]+)\s*\$?\s*([0-9][0-9,]*(?:\.[0-9]+)?)(?!\s*(?:[kmbKtT]\b|bn\b|mn\b|thousand|million|billion|trillion))/i);
  if (!priceMatch) return null;
  const price = Number(priceMatch[1].replace(/,/g, ""));
  if (!Number.isFinite(price) || price <= 0) return null;

  const pctMatch = clean.match(/([+-]\s*[0-9]+(?:\.[0-9]+)?)\s*%/);
  const rsiMatch = clean.match(/RSI(?:\(\d+\))?[\s:=]+([0-9]+(?:\.[0-9]+)?)/i);
  const emaMatch = clean.match(/EMA(?:\(\d+\))?[\s:=]+\$?([0-9][0-9,]*(?:\.[0-9]+)?)/i);
  const macdMatch = clean.match(/MACD[\s:=]+([+-]?[0-9]+(?:\.[0-9]+)?)/i);

  // Require an explicit quote/indicator cue so plain news headlines containing a dollar figure
  // never get misclassified as a market chart.
  const hasMarketCue =
    Boolean(pctMatch || rsiMatch || emaMatch || macdMatch) ||
    /\b(?:trading at|close=|price[:\s]|24h|quote)\b/i.test(clean);
  if (!hasMarketCue) return null;

  const prefix = clean.split(/[:(]/)[0]?.trim() || "";
  const lowerPrefix = prefix.toLowerCase();
  let matched = KNOWN_ASSET_NAMES[lowerPrefix];
  if (!matched) {
    for (const [k, info] of Object.entries(KNOWN_ASSET_NAMES)) {
      if (new RegExp(`\\b${k}\\b`, "i").test(clean)) {
        matched = info;
        break;
      }
    }
  }
  const tickerMatch = clean.match(/\(([A-Z]{2,6}(?:-USD)?)\)/);
  const symbol = matched?.symbol ?? tickerMatch?.[1] ?? (prefix.length >= 2 && prefix.length <= 6 ? prefix.toUpperCase() : "");
  if (!symbol) return null;

  const minRealistic = FALLBACK_MIN_REALISTIC_PRICE[symbol];
  if (minRealistic && price < minRealistic) return null;

  return hydrateChartAsset({
    symbol,
    name: matched?.name ?? (prefix || symbol),
    asset_class: matched?.assetClass ?? "market",
    price,
    change_pct: pctMatch ? Number(pctMatch[1].replace(/\s+/g, "")) : 0,
    rsi: rsiMatch ? Number(rsiMatch[1]) : undefined,
    ema20: emaMatch ? Number(emaMatch[1].replace(/,/g, "")) : undefined,
    macd_hist: macdMatch ? Number(macdMatch[1]) : undefined,
  });
}

/** Extract structured market charts from an ActivityCard (prefers `card.meta.charts`, falls back to parsing radar lines). */
export function extractRadarChartsFromCard(card: ActivityCard): RadarChartAsset[] {
  const out: RadarChartAsset[] = [];
  const seen = new Set<string>();
  const meta = asRecord(card.meta);

  if (Array.isArray(meta.charts)) {
    for (const entry of meta.charts) {
      const hydrated = hydrateChartAsset(asRecord(entry));
      if (hydrated && !seen.has(hydrated.symbol)) {
        seen.add(hydrated.symbol);
        out.push(hydrated);
      }
    }
  }
  if (out.length > 0) return out;

  const isRadarOrBriefing =
    card.connector === "research" ||
    card.kind === "trend" ||
    card.connector.startsWith("briefing:");
  if (!isRadarOrBriefing) return [];

  const lines = `${card.title}\n${card.body}`.split(/\r?\n/);
  for (const line of lines) {
    const parsed = parseChartLineFallback(line);
    if (parsed && !seen.has(parsed.symbol)) {
      seen.add(parsed.symbol);
      out.push(parsed);
    }
  }
  return out;
}

function inferNewsSentiment(text: string): NewsSentiment {
  const low = text.toLowerCase();
  if (/(drop|plunge|outflow|warn|lawsuit|hack|breach|delay|bearish|crash|risk|outage)/.test(low)) {
    return "caution";
  }
  if (/(surge|rally|inflow|record|breakout|growth|launch|release|upgrade|beats|gains|bullish|approved)/.test(low)) {
    return "positive";
  }
  return "neutral";
}

function inferNewsCategory(topic: string, text: string): string {
  const low = `${topic} ${text}`.toLowerCase();
  if (/(^|\b)(x_trends?|x\s+trends?|twitter|trending\s+on\s+x|social\/x)(\b|$)/i.test(low)) return "X Trends";
  if (/(btc|bitcoin|eth|ethereum|sol|solana|crypto|defi|token|blockchain)/.test(low)) return "Crypto";
  if (/(stock|market|nvda|nvidia|fed|macro|etf|earnings|finance|nifty|sensex|reliance|wipro|tcs|shares?|gold|oil)/.test(low)) return "Markets";
  if (/(rust|ai|llm|agent|dev|code|github|hacker news|software|gpu|chip)/.test(low)) return "AI & Dev";
  return "World";
}

function sanitizeImageUrl(raw: string): string | undefined {
  const clean = raw.trim();
  if (!/^https?:\/\//i.test(clean)) return undefined;
  if (/\.svg(?:\?|$)/i.test(clean)) return undefined;
  return clean;
}

/** Detect SEC EDGAR filings, PDFs, and technical/research documents so they render with a doc icon, never inside NewsBox. */
export function classifyResearchDoc(
  source: string,
  title: string,
  url?: string,
): { kind: "sec" | "pdf" | "doc"; docType: string } | null {
  const s = source.toLowerCase();
  const t = title.toLowerCase();
  const u = (url ?? "").toLowerCase();

  if (
    s.includes("edgar") ||
    s.includes("sec") ||
    u.includes("sec.gov/") ||
    /\b(?:form\s+)?(?:10-k|10-q|8-k|20-f|6-k|s-1|def\s*14a|13f|sc\s*13[dg])\b/i.test(title)
  ) {
    const formMatch = title.match(/\b(10-K|10-Q|8-K|20-F|6-K|S-1|DEF\s*14A|13F|Form\s*4)\b/i);
    return {
      kind: "sec",
      docType: formMatch ? `SEC ${formMatch[1].toUpperCase().replace(/\s+/g, " ")}` : "SEC Filing",
    };
  }
  if (/\.pdf(?:[?#]|$)/i.test(u) || /\bpdf\b/i.test(t) || s.includes("pdf")) {
    return { kind: "pdf", docType: "PDF" };
  }
  if (
    s.startsWith("docs/") ||
    s === "docs" ||
    s.includes("dev_docs") ||
    s.includes("arxiv") ||
    u.includes("arxiv.org/") ||
    u.includes("docs.rs/") ||
    u.includes("developer.mozilla.org/") ||
    /\b(?:whitepaper|research\s+paper|technical\s+report|api\s+reference)\b/i.test(t)
  ) {
    return {
      kind: "doc",
      docType: u.includes("arxiv.org/") || /\b(?:paper|whitepaper)\b/i.test(t) ? "Research Doc" : "Docs",
    };
  }
  return null;
}

/** Build a clean 1–2 sentence executive takeaway synthesizing charts, news, and docs for a visual card. */
export function buildExecutiveSummary(
  charts: readonly RadarChartAsset[],
  news: readonly NewsCardItem[],
  docs: readonly DocCardItem[],
): string | null {
  const parts: string[] = [];
  if (charts.length > 0) {
    const lead = charts[0]!;
    const move = `${lead.changePct >= 0 ? "+" : ""}${lead.changePct.toFixed(1)}%`;
    const tone =
      lead.aiOutlook.direction === "up"
        ? "positive momentum"
        : lead.aiOutlook.direction === "down"
          ? "softer momentum"
          : "steady trading";
    if (charts.length > 1) {
      const others = charts
        .slice(1, 4)
        .map((c) => c.name || c.symbol)
        .filter(Boolean)
        .join(", ");
      parts.push(
        `${lead.name} is ${move} with ${tone}, alongside ${others} in your market snapshot.`,
      );
    } else {
      parts.push(`${lead.name} is ${move} with ${tone}.`);
    }
  }
  if (news.length > 0) {
    const top = news[0]!;
    const snippet = (top.summary || top.why || top.title).replace(/\s+/g, " ").trim();
    if (snippet) {
      parts.push(snippet.length > 150 ? `${snippet.slice(0, 147).trimEnd()}…` : snippet);
    }
  }
  if (docs.length > 0 && parts.length < 2) {
    const firstDoc = docs[0]!;
    parts.push(`${docs.length} reference ${docs.length === 1 ? "document" : "documents"} attached (${firstDoc.docType}).`);
  }
  return parts.length > 0 ? parts.join(" ") : null;
}

/** Extract SEC filings, PDFs & research documents from an ActivityCard (if present in `card.meta.docs` or `card.meta.news`). */
export function extractDocsFromCard(card: ActivityCard): DocCardItem[] {
  const out: DocCardItem[] = [];
  const meta = asRecord(card.meta);
  const rawList = [
    ...(Array.isArray(meta.docs) ? meta.docs : []),
    ...(Array.isArray(meta.news) ? meta.news : []),
  ];
  for (let i = 0; i < rawList.length; i += 1) {
    const item = asRecord(rawList[i]);
    const title = asStr(item.title);
    if (!title) continue;
    const source = asStr(item.source) || "Document";
    const url = asStr(item.url) || undefined;
    const classified = classifyResearchDoc(source, title, url);
    if (!classified) continue;
    out.push({
      id: `${card.id}-doc-${i}`,
      kind: classified.kind,
      docType: asStr(item.doc_type ?? item.docType) || classified.docType,
      title,
      source: classified.kind === "sec" ? "SEC EDGAR" : source,
      dateLabel: asStr(item.date ?? item.time_label ?? item.timeLabel) || undefined,
      url,
    });
  }
  return out.slice(0, 6);
}

function extractQaList(rec: Record<string, unknown>): NewsQaItem[] | undefined {
  const out: NewsQaItem[] = [];
  const seen = new Set<string>();
  const pushQa = (qRaw: unknown, aRaw: unknown) => {
    const q = asStr(qRaw);
    const a = asStr(aRaw);
    if (!a) return;
    const key = `${q.toLowerCase()}|${a.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ q: q || "Key question", a });
  };
  for (const key of ["qa", "faq", "faqs"]) {
    const val = rec[key];
    if (Array.isArray(val)) {
      for (const entry of val) {
        if (entry && typeof entry === "object") {
          const obj = entry as Record<string, unknown>;
          pushQa(obj.question ?? obj.q, obj.answer ?? obj.a ?? obj.text ?? obj.body);
        } else if (typeof entry === "string" && entry.trim()) {
          const m = /^Q:\s*(.+?)\s*(?:—|-|\n)\s*(?:A:\s*)?(.+)$/i.exec(entry.trim());
          if (m) pushQa(m[1], m[2]);
          else pushQa("FAQ", entry.trim());
        }
      }
    } else if (val && typeof val === "object") {
      const obj = val as Record<string, unknown>;
      pushQa(obj.question ?? obj.q, obj.answer ?? obj.a);
    }
  }
  if (rec.question !== undefined || rec.answer !== undefined) {
    pushQa(rec.question, rec.answer);
  }
  return out.length > 0 ? out.slice(0, 6) : undefined;
}

function extractCommentsList(rec: Record<string, unknown>): string[] | undefined {
  const out: string[] = [];
  const pushText = (raw: unknown) => {
    const s = asStr(raw);
    if (s && !out.includes(s)) out.push(s);
  };
  for (const key of ["comments", "top_comments", "replies"]) {
    const val = rec[key];
    if (Array.isArray(val)) {
      for (const entry of val) {
        if (typeof entry === "string") {
          pushText(entry);
        } else if (entry && typeof entry === "object") {
          const obj = entry as Record<string, unknown>;
          const author = asStr(obj.author ?? obj.user ?? obj.handle);
          const body = asStr(obj.text ?? obj.body ?? obj.comment ?? obj.content ?? obj.title);
          if (body) pushText(author ? `${author}: ${body}` : body);
        }
      }
    } else if (typeof val === "string") {
      pushText(val);
    }
  }
  return out.length > 0 ? out.slice(0, 6) : undefined;
}

function normalizeNewsCategory(rawCategory: string, source: string, topic: string, title: string): string {
  const srcLow = source.trim().toLowerCase();
  const catLow = rawCategory.trim().toLowerCase();
  if (srcLow === "x" || srcLow === "twitter" || catLow === "x" || catLow === "x trends" || catLow === "twitter") {
    return "X";
  }
  if (srcLow === "reddit" || topic.trim().toLowerCase().startsWith("r/") || catLow === "reddit") {
    return "Reddit";
  }
  return rawCategory.trim() || inferNewsCategory(topic || source, title);
}

function canonicalNewsUrl(raw: string | undefined): string {
  if (!raw) return "";
  const low = raw.trim().toLowerCase();
  return low.split("#")[0]!.split("?")[0]!.replace(/\/+$/, "");
}

function normalizedNewsTitle(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function dedupeNewsItems(items: readonly NewsCardItem[]): NewsCardItem[] {
  const out: NewsCardItem[] = [];
  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  for (const item of items) {
    const canonUrl = canonicalNewsUrl(item.url);
    const normTitle = normalizedNewsTitle(item.title);
    if (canonUrl && seenUrls.has(canonUrl)) continue;
    if (normTitle.length >= 10 && seenTitles.has(normTitle)) continue;
    if (canonUrl) seenUrls.add(canonUrl);
    if (normTitle.length >= 10) seenTitles.add(normTitle);
    out.push(item);
  }
  return out;
}

const CJK_OR_FOREIGN_TREND_RE = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\u0600-\u06FF\u0E00-\u0E7F]/;

/**
 * Returns `true` when an X item or card is just raw trending `#hashtag` spam (e.g.
 * `"X Niche Radar · 5 trending #hashtags"`, `"#ViVi国宝級イケメンランキング"`, `"Trending on X: #..."`).
 * Trending hashtags stay in background AI context for post suggestions and NEVER belong in Morning/Market cards.
 */
export function isRawXHashtagNoise(title: string, summary = "", cardId = ""): boolean {
  const t = title.trim();
  const s = summary.trim();
  const combined = `${t} ${s}`;
  if (/^xgrowth-/i.test(cardId) && /trending\s+#?hashtags?|x\s+niche\s+radar/i.test(combined)) {
    return true;
  }
  if (/^x\s+niche\s+radar\b/i.test(t) || /\btrending\s+#?hashtags?\b/i.test(t)) {
    return true;
  }
  if (/^#[^\s]+(?:\s*,\s*#[^\s]+)*$/i.test(t) || /\btrending\s+on\s+x:\s*#/i.test(combined)) {
    return true;
  }
  if (/#\S+/.test(combined) && CJK_OR_FOREIGN_TREND_RE.test(combined)) {
    return true;
  }
  return false;
}

/** Extract structured news items from an ActivityCard (excludes SEC filings / PDFs / technical docs / raw X hashtag spam). */
export function extractNewsFromCard(card: ActivityCard, chartSymbols: Set<string> = new Set()): NewsCardItem[] {
  if (isRawXHashtagNoise(card.title || "", card.summary || "", card.id || "")) {
    return [];
  }
  const meta = asRecord(card.meta);
  const metaNewsList = [
    ...(Array.isArray(meta.news) ? meta.news : []),
    ...(Array.isArray(meta.x_trends)
      ? meta.x_trends.map((t) => ({ ...asRecord(t), category: "X", source: asStr(asRecord(t).source) || "X" }))
      : []),
  ];
  if (metaNewsList.length > 0) {
    const items: NewsCardItem[] = [];
    metaNewsList.forEach((raw, idx) => {
      const rec = asRecord(raw);
      const title = asStr(rec.title);
      if (!title) return;
      const source = asStr(rec.source) || "Radar";
      const url = asStr(rec.url) || undefined;
      if (classifyResearchDoc(source, title, url)) return;
      const summary = asStr(rec.summary) || undefined;
      if (isRawXHashtagNoise(title, summary || "", asStr(rec.id))) return;
      const whyItHappened = asStr(rec.why_it_happened ?? rec.why) || undefined;
      const whatItMeans = asStr(rec.what_it_means_for_you ?? rec.for_you ?? rec.forYou) || undefined;
      const qa = extractQaList(rec);
      const comments = extractCommentsList(rec);
      const why = summary || whatItMeans || whyItHappened || "";
      const sentRaw = asStr(rec.sentiment).toLowerCase();
      const sentiment: NewsSentiment =
        sentRaw === "positive" || sentRaw === "caution" || sentRaw === "neutral"
          ? sentRaw
          : inferNewsSentiment(`${title} ${why}`);
      const topic = asStr(rec.topic) || (source === "X" ? "X" : "Radar");
      items.push({
        id: asStr(rec.id) || `${card.id}-n-${idx}`,
        category: normalizeNewsCategory(asStr(rec.category), source, topic, title),
        source,
        title,
        why,
        summary,
        whyItHappened,
        whatItMeans,
        qa,
        comments,
        sentiment,
        topic,
        timeLabel: asStr(rec.time_label ?? rec.timeLabel) || "",
        url,
        imageUrl: sanitizeImageUrl(asStr(rec.image_url ?? rec.imageUrl ?? rec.thumbnail ?? rec.image)),
      });
    });
    if (items.length > 0) return dedupeNewsItems(items);
  }

  if (card.connector !== "research" && card.kind !== "trend") return [];
  const isXTrendCard = card.connector === "x" || card.connector === "twitter";
  const items: NewsCardItem[] = [];
  const lines = card.body
    .split(/\r?\n/)
    .map((l) => l.replace(/^[•\-*\s]+/, "").trim())
    .filter((l) => l.length >= 24);
  lines.forEach((line, idx) => {
    if (parseChartLineFallback(line)) return;
    const colonIdx = line.indexOf(":");
    const topic = colonIdx > 0 && colonIdx < 36 ? line.slice(0, colonIdx).trim() : isXTrendCard ? "X" : "Radar";
    if (chartSymbols.has(topic.toUpperCase())) return;
    const rest = colonIdx > 0 && colonIdx < 36 ? line.slice(colonIdx + 1).trim() : line;
    const [headlinePart, ...whyParts] = rest.split(/\s[—|]\s|\s\(/);
    const title = (headlinePart || rest).replace(/\)$/, "").trim();
    const why = whyParts.join(" — ").replace(/\)$/, "").trim();
    if (!title) return;
    if (isRawXHashtagNoise(title, why, card.id)) return;
    const source = isXTrendCard ? "X" : topic.startsWith("r/") ? "Reddit" : "Radar";
    items.push({
      id: `${card.id}-line-${idx}`,
      category: normalizeNewsCategory(isXTrendCard ? "X" : "", source, topic, title),
      source,
      title,
      why,
      sentiment: inferNewsSentiment(`${title} ${why}`),
      topic,
      timeLabel: "",
      url: asStr(asRecord(card).source_url) || asStr(meta.source_url) || undefined,
    });
  });
  return dedupeNewsItems(items).slice(0, 6);
}

/** Normalize live weather data into a rich WeatherCardData object for WeatherBox. */
export function normalizeWeatherCardData(
  weather: LiveSystemWeather | null | undefined,
  fallbackLocation = "Your Location",
): WeatherCardData | null {
  if (!weather) return null;
  const tempC = asNum(weather.temp_c);
  if (tempC === null) return null;
  const feelsLikeC = asNum(weather.feels_like_c) ?? tempC;
  const humidityPct = Math.max(0, Math.min(100, Math.round(asNum(weather.humidity_pct) ?? 48)));
  const windKmph = Math.max(0, Math.round(asNum(weather.wind_kmph) ?? 10));
  const condition = weather.condition?.trim() || "Fair";
  const location = weather.location?.trim() || fallbackLocation;

  let hourly: WeatherHourPoint[] =
    Array.isArray(weather.hourly) && weather.hourly.length >= 3
      ? weather.hourly.slice(0, 6).map((pt, idx) => ({
          label: idx === 0 ? "Now" : pt.label,
          temp: Math.round(pt.temp),
          rain: Math.max(0, Math.min(100, Math.round(pt.rain))),
        }))
      : [];

  if (hourly.length < 3) {
    const offsets = [0, 1, 2, 1, -1, -3];
    const rainBase = /rain|drizzle|storm|shower/i.test(condition) ? 62 : /cloud|fog|haze/i.test(condition) ? 18 : 6;
    const nowHour = new Date().getHours();
    hourly = offsets.map((delta, i) => ({
      label: i === 0 ? "Now" : `${String((nowHour + i * 3) % 24).padStart(2, "0")}:00`,
      temp: Math.round(tempC + delta),
      rain: Math.max(0, Math.min(95, rainBase + (i === 2 ? 10 : i === 5 ? -4 : 0))),
    }));
  }

  const temps = hourly.map((h) => h.temp);
  const hiC = Math.round(asNum(weather.hi_c) ?? Math.max(tempC, ...temps));
  const loC = Math.round(asNum(weather.lo_c) ?? Math.min(tempC, ...temps));
  const uvIndex =
    typeof weather.uv_index === "number" && Number.isFinite(weather.uv_index)
      ? Math.max(0, Math.min(11, Math.round(weather.uv_index)))
      : /clear|sun/i.test(condition)
        ? 6
        : /cloud|partly/i.test(condition)
          ? 4
          : 2;

  return {
    location,
    localTime: weather.local_time?.trim() || undefined,
    tempC: Math.round(tempC),
    feelsLikeC: Math.round(feelsLikeC),
    condition,
    humidityPct,
    windKmph,
    hiC,
    loC,
    uvIndex,
    hourly,
  };
}

export function classifyCardChannel(card: ActivityCard): Exclude<TodayChannelKey, "all"> | null {
  const c = (card.connector || "").toLowerCase();
  if (c === "gmail" || c === "email" || c === "mail" || c === "imap") return "email";
  if (c === "whatsapp") return "whatsapp";
  if (c === "x" || c === "twitter") return "x";
  if (
    card.kind === "calendar" ||
    c === "calendar" ||
    c === "apple_calendar" ||
    c === "google_calendar"
  ) {
    return "calendar";
  }
  return null;
}

/** Aggregate live "So far today" counts across Email, WhatsApp, X, and Calendar. */
export function extractTodayChannelCounts(cards: ActivityCard[]): TodayChannelCounts {
  const counts: TodayChannelCounts = {
    email: 0,
    whatsapp: 0,
    x: 0,
    calendar: 0,
    pending: { email: 0, whatsapp: 0, x: 0, calendar: 0 },
  };

  for (const card of cards) {
    const ch = classifyCardChannel(card);
    if (ch) {
      counts[ch] += 1;
      if (card.kind === "draft" && card.status === "pending_approval") {
        counts.pending[ch] += 1;
      }
      continue;
    }
    if (card.connector.startsWith("briefing:")) {
      const metaCounts = asRecord(asRecord(card.meta).counts);
      counts.email = Math.max(counts.email, Math.round(asNum(metaCounts.email) ?? 0));
      counts.whatsapp = Math.max(counts.whatsapp, Math.round(asNum(metaCounts.whatsapp) ?? 0));
      counts.x = Math.max(counts.x, Math.round(asNum(metaCounts.x) ?? 0));
      counts.calendar = Math.max(counts.calendar, Math.round(asNum(metaCounts.calendar) ?? 0));
    }
  }
  return counts;
}

/** Build structured visual cards for an interactive Chat turn (weather, market charts, news). */
export function buildChatVisualsFromTurn(args: {
  userPrompt: string;
  news?: ChatNews | null;
  liveContext?: LiveSystemContext | null;
  liveWeather?: LiveSystemWeather | null;
  researchRows?: Array<Record<string, unknown>>;
}): ChatVisualPayload | undefined {
  const prompt = args.userPrompt.toLowerCase();
  const payload: ChatVisualPayload = {};

  const wantsWeather =
    /\b(weath?er|wether|wetehr|temp(?:erature)?|forecast|rain(?:ing|y)?|humid(?:ity)?|climate|how hot|how cold|outside|umbrella)\b/.test(
      prompt,
    );
  const weatherSource = args.liveWeather ?? (wantsWeather ? args.liveContext?.weather : null);
  if (weatherSource) {
    const w = normalizeWeatherCardData(weatherSource);
    if (w) payload.weather = w;
  }

  if (Array.isArray(args.researchRows) && args.researchRows.length > 0) {
    const charts: RadarChartAsset[] = [];
    const seen = new Set<string>();
    const news: NewsCardItem[] = [];
    const docs: DocCardItem[] = [];

    const bySym = new Map<string, Record<string, unknown>>();
    for (const row of args.researchRows) {
      const source = asStr(row.source).toLowerCase();
      if (
        source.includes("funding") ||
        source.includes("open_interest") ||
        source.includes("etf_flows") ||
        source.includes("fear_greed") ||
        source.includes("onchain") ||
        source.includes("whales")
      ) {
        continue;
      }
      const metrics = asRecord(row.metrics);
      const rawSym = (asStr(metrics.symbol) || "").toUpperCase();
      const normKey = rawSym.endsWith("-USD") ? rawSym.slice(0, -4) : rawSym;
      if (normKey && (metrics.price !== undefined || metrics.close !== undefined || metrics.closes !== undefined)) {
        const prev = bySym.get(normKey) ?? {};
        // Keep the full Yahoo symbol (e.g. BTC-USD) and real quote price/currency over TA-only close rows.
        const mergedSymbol =
          (asStr(prev.symbol).endsWith("-USD") ? asStr(prev.symbol) : "") ||
          (rawSym.endsWith("-USD") ? rawSym : rawSym || asStr(prev.symbol));
        bySym.set(normKey, {
          ...prev,
          ...metrics,
          symbol: mergedSymbol || normKey,
          ...(prev.price !== undefined && metrics.price === undefined ? { price: prev.price } : {}),
          ...(prev.currency && !metrics.currency ? { currency: prev.currency } : {}),
          source_url: asStr(row.url) || asStr(prev.source_url) || undefined,
        });
      } else {
        const title = asStr(row.title);
        if (title) {
          const url = asStr(row.url) || undefined;
          const docKind = classifyResearchDoc(asStr(row.source), title, url);
          if (docKind) {
            const rawDate = asStr(row.date).slice(0, 10);
            docs.push({
              id: `turn-doc-${docs.length}`,
              kind: docKind.kind,
              docType: docKind.docType,
              title,
              source: docKind.kind === "sec" ? "SEC EDGAR" : asStr(row.source).split("/").pop() || "Docs",
              dateLabel: rawDate || undefined,
              url,
            });
          } else {
            const summary = asStr(row.summary) || undefined;
            const whyItHappened = asStr(metrics.why_it_happened ?? metrics.why) || undefined;
            const whatItMeans = asStr(metrics.what_it_means_for_you ?? metrics.for_you ?? metrics.forYou) || undefined;
            const qa = extractQaList(metrics) ?? extractQaList(row);
            const comments = extractCommentsList(metrics) ?? extractCommentsList(row);
            const why = summary || whatItMeans || whyItHappened || "";
            const feedLabel = asStr(metrics.feed) || asStr(row.source).split("/").pop() || "Inveda";
            const topic = asStr(metrics.article_category) || feedLabel;
            news.push({
              id: `turn-n-${news.length}`,
              category: normalizeNewsCategory(asStr(metrics.category), feedLabel, topic, title),
              source: feedLabel,
              title,
              why,
              summary,
              whyItHappened,
              whatItMeans,
              qa,
              comments,
              sentiment: inferNewsSentiment(`${title} ${why}`),
              topic,
              timeLabel: "",
              url,
              imageUrl: sanitizeImageUrl(
                asStr(metrics.image_url ?? metrics.imageUrl ?? metrics.thumbnail ?? metrics.image ?? row.image_url),
              ),
            });
          }
        }
      }
    }
    for (const merged of bySym.values()) {
      const hydrated = hydrateChartAsset(merged);
      if (hydrated && !seen.has(hydrated.symbol)) {
        seen.add(hydrated.symbol);
        charts.push(hydrated);
      }
    }
    if (charts.length > 0) payload.charts = charts;
    const dedupedNews = dedupeNewsItems(news);
    if (dedupedNews.length > 0) payload.news = dedupedNews.slice(0, 8);
    if (docs.length > 0) payload.docs = docs.slice(0, 6);
  }

  if ((!payload.news || payload.news.length === 0) && args.news && args.news.articles.length > 0) {
    const primarySource = args.news.sources[0] || "News";
    payload.news = args.news.articles.slice(0, 6).map((item, idx) => {
      const summary = item.summary?.trim() || undefined;
      const whyItHappened = item.why?.trim() || undefined;
      const whatItMeans = item.forYou?.trim() || undefined;
      const qa: NewsQaItem[] | undefined =
        item.question?.trim() && item.answer?.trim()
          ? [{ q: item.question.trim(), a: item.answer.trim() }]
          : item.answer?.trim()
            ? [{ q: "Key takeaway", a: item.answer.trim() }]
            : undefined;
      const whyText = summary || whyItHappened || whatItMeans || "";
      const topic = item.topic || item.category || "Headlines";
      return {
        id: `chat-news-${idx}`,
        category: normalizeNewsCategory(item.category || "", primarySource, topic, item.title),
        source: primarySource,
        title: item.title,
        why: whyText,
        summary,
        whyItHappened,
        whatItMeans,
        qa,
        sentiment: inferNewsSentiment(`${item.title} ${whyText}`),
        topic,
        timeLabel: "",
        url: item.url || undefined,
        imageUrl: sanitizeImageUrl(asStr(item.imageUrl)),
      };
    });
  }

  if (!payload.charts && !payload.weather && !payload.news && !payload.docs) return undefined;
  return payload;
}
