// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildChatVisualsFromTurn,
  extractNewsFromCard,
  extractRadarChartsFromCard,
  extractTodayChannelCounts,
  hydrateChartAsset,
  normalizeWeatherCardData,
} from "../model/chatCardsData";
import type { ActivityCard } from "../model/inagentClient";
import { NewsBox } from "./NewsBox";
import { RadarChartBox } from "./RadarChartBox";
import { TodayChannelStrip } from "./TodayChannelStrip";
import { WeatherBox } from "./WeatherBox";

function makeAsset(symbol: string, name: string, price: number, changePct: number, rsiVal: number) {
  const asset = hydrateChartAsset({
    symbol,
    name,
    asset_class: symbol === "NVDA" ? "equity" : "crypto",
    price,
    change_pct: changePct,
    rsi: rsiVal,
    ema20: price * (changePct >= 0 ? 0.97 : 1.03),
    macd_hist: changePct >= 0 ? 12.4 : -8.5,
  });
  if (!asset) throw new Error(`Failed to hydrate ${symbol}`);
  return asset;
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
});

describe("Chat visual cards & data hydration", () => {
  it("renders RadarChartBox directly without tabs when fewer than 3 charts exist", async () => {
    const btc = makeAsset("BTC", "Bitcoin", 89420, 3.42, 64.2);
    const eth = makeAsset("ETH", "Ethereum", 3180, -1.8, 39.5);
    await act(async () => {
      root.render(createElement(RadarChartBox, { assets: [btc, eth] }));
    });

    expect(host.querySelector('[data-radar-tabbed="false"]')).not.toBeNull();
    expect(host.querySelector('[role="tablist"]')).toBeNull();
    expect(host.querySelector('[data-radar-asset="BTC"]')).not.toBeNull();
    expect(host.querySelector('[data-radar-asset="ETH"]')).not.toBeNull();
    expect(host.textContent).toContain("AI Thinks: Up");
  });

  it("renders RadarChartBox in tabs when 3 or more charts exist and toggles AI Outlook with a ghost button", async () => {
    const assets = [
      makeAsset("BTC", "Bitcoin", 89420, 3.42, 64.2),
      makeAsset("ETH", "Ethereum", 3180, -2.1, 38.0),
      makeAsset("NVDA", "NVIDIA", 142.8, 2.4, 61.5),
    ];
    await act(async () => {
      root.render(createElement(RadarChartBox, { assets }));
    });

    expect(host.querySelector('[data-radar-tabbed="true"]')).not.toBeNull();
    expect(host.querySelectorAll('[role="tab"]').length).toBe(3);
    expect(host.querySelector('[data-radar-asset="BTC"]')).not.toBeNull();
    expect(host.querySelector('[data-ai-projection-cone="true"]')).not.toBeNull();

    const toggleBtn = host.querySelector('[data-toggle-ai-outlook="true"]') as HTMLButtonElement;
    expect(toggleBtn.className).toContain("btn-ghost");
    await act(async () => {
      toggleBtn.click();
    });
    expect(host.querySelector('[data-ai-projection-cone="true"]')).toBeNull();

    const nvdaTab = host.querySelector('[data-radar-tab="NVDA"]') as HTMLButtonElement;
    await act(async () => {
      nvdaTab.click();
    });
    expect(host.querySelector('[data-radar-asset="NVDA"]')).not.toBeNull();
  });

  it("renders WeatherBox with location pill, hourly curve, and metric gauges", async () => {
    const weather = normalizeWeatherCardData({
      location: "Austin, US",
      local_time: "14:30",
      temp_c: "24",
      feels_like_c: "25",
      condition: "Partly cloudy",
      humidity_pct: "46",
      wind_kmph: "12",
      hi_c: "27",
      lo_c: "17",
      uv_index: 6,
      hourly: [
        { label: "Now", temp: 24, rain: 10 },
        { label: "17:00", temp: 26, rain: 15 },
        { label: "20:00", temp: 22, rain: 30 },
        { label: "23:00", temp: 19, rain: 10 },
      ],
    });
    expect(weather).not.toBeNull();
    await act(async () => {
      root.render(createElement(WeatherBox, { weather: weather! }));
    });
    expect(host.textContent).toContain("Austin, US");
    expect(host.textContent).toContain("24°C");
    expect(host.textContent).toContain("46%");
    expect(host.textContent).toContain("12 km/h");
  });

  it("renders NewsBox with ghost filter/Ask buttons and filters by category", async () => {
    const onAsk = vi.fn();
    await act(async () => {
      root.render(
        createElement(NewsBox, {
          items: [
            {
              id: "n1",
              category: "Crypto",
              source: "Reuters",
              title: "Spot Bitcoin ETFs record $612M inflows",
              why: "Institutional demand expanded across spot desks.",
              sentiment: "positive",
              topic: "Bitcoin",
              timeLabel: "1h ago",
              imageUrl: "https://cdn.example.com/btc.jpg",
            },
            {
              id: "n2",
              category: "AI & Dev",
              source: "Hacker News",
              title: "Rust 1.88 slashes incremental compile times",
              why: "Faster parallel front-end parsing.",
              sentiment: "positive",
              topic: "Rust",
              timeLabel: "2h ago",
            },
          ],
          onAskAboutNews: onAsk,
        }),
      );
    });

    expect(host.querySelectorAll('[data-news-item="true"]').length).toBe(2);
    const thumb = host.querySelector('[data-news-thumb="n1"]') as HTMLImageElement | null;
    expect(thumb?.getAttribute("src")).toBe("https://cdn.example.com/btc.jpg");
    expect(host.querySelector('[data-news-thumb="n2"]')).toBeNull();
    const buttons = Array.from(host.querySelectorAll("button"));
    const cryptoFilter = buttons.find((b) => b.textContent?.trim() === "Crypto")!;
    expect(cryptoFilter.className).toContain("btn-ghost");
    await act(async () => {
      cryptoFilter.click();
    });
    expect(host.querySelectorAll('[data-news-item="true"]').length).toBe(1);
    expect(host.textContent).not.toContain("Rust 1.88");

    const askBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Ask",
    )!;
    expect(askBtn.className).toContain("btn-ghost");
    await act(async () => {
      askBtn.click();
    });
    expect(onAsk).toHaveBeenCalledTimes(1);
  });

  it("renders TodayChannelStrip with Email, WhatsApp, X, Calendar counts and filters on click", async () => {
    const onSelect = vi.fn();
    const cards: ActivityCard[] = [
      { id: "1", connector: "gmail", kind: "watch", title: "Invoice", summary: "", body: "", status: "info" },
      { id: "2", connector: "whatsapp", kind: "draft", title: "Reply Carlos", summary: "", body: "Sure", status: "pending_approval" },
      { id: "3", connector: "x", kind: "draft", title: "Reply @dev", summary: "", body: "Thanks!", status: "pending_approval" },
      { id: "4", connector: "calendar", kind: "calendar", title: "Sync", summary: "", body: "", status: "info" },
    ];
    const counts = extractTodayChannelCounts(cards);
    expect(counts.email).toBe(1);
    expect(counts.whatsapp).toBe(1);
    expect(counts.x).toBe(1);
    expect(counts.calendar).toBe(1);
    expect(counts.pending.whatsapp).toBe(1);
    expect(counts.pending.x).toBe(1);

    await act(async () => {
      root.render(
        createElement(TodayChannelStrip, {
          counts,
          activeChannel: "all",
          onSelectChannel: onSelect,
        }),
      );
    });
    const xBtn = host.querySelector('[data-today-channel="x"]') as HTMLButtonElement;
    await act(async () => {
      xBtn.click();
    });
    expect(onSelect).toHaveBeenCalledWith("x");
  });

  it("extracts structured charts & news from legacy radar cards and live chat turns", () => {
    const legacyCard: ActivityCard = {
      id: "radar-legacy",
      connector: "research",
      kind: "trend",
      title: "Research Radar · 2 fresh updates",
      summary: "Bitcoin update",
      body: "• Bitcoin: trading at $89,420 (+3.42%) RSI(14)=64.2\n• Rust: Compiler lands faster incremental builds — cuts debug compile latency by 25%",
      status: "open",
    };
    const charts = extractRadarChartsFromCard(legacyCard);
    expect(charts.length).toBe(1);
    expect(charts[0]!.symbol).toBe("BTC");
    expect(charts[0]!.price).toBe(89420);

    const news = extractNewsFromCard(legacyCard, new Set(["BTC"]));
    expect(news.length).toBe(1);
    expect(news[0]!.topic).toBe("Rust");

    const turnVisuals = buildChatVisualsFromTurn({
      userPrompt: "How is the weather outside today?",
      liveContext: {
        unix_now: 1_796_000_000,
        utc_date: "2026-12-13",
        day_of_week: "Sunday",
        weather: {
          location: "Delhi",
          temp_c: "22",
          feels_like_c: "21",
          condition: "Clear sky",
          humidity_pct: "40",
          wind_kmph: "9",
        },
        research_sources: ["web"],
        calendar_supported: false,
      },
    });
    expect(turnVisuals?.weather?.location).toBe("Delhi");
    expect(turnVisuals?.weather?.hourly.length).toBe(6);
  });
});
