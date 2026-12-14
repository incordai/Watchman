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
import { DocsBox } from "./DocsBox";
import { NewsBox, siteFaviconUrls } from "./NewsBox";
import { RadarChartBox } from "./RadarChartBox";
import { TodayChannelStrip } from "./TodayChannelStrip";
import { WeatherBox } from "./WeatherBox";
import { cleanReadableSocialBody, isCardReadableForUi, parseStructuredCard } from "./AssistantActivityCards";
import { formatMessageForHistory } from "../model/chatPrompt";
import { findLastAssistantReply, isRepeatLastReplyRequest } from "../model/chatReply";
import {
  clearCardAudioRegistryForTests,
  findMatchingCardAudio,
  isPlayCardSummaryRequest,
  registerCardAudioSummary,
} from "../model/cardAudio";
import {
  detectPersonalToolNeeds,
  extractRequestedWeatherLocation,
  extractWatchmanLiveToolCalls,
  fetchPersonalContextWithData,
  runWatchmanLiveToolCalls,
} from "../model/personalTools";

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

  it("never misparses Bitcoin ETF $2B inflow headlines as a $2 BTC chart", () => {
    const headlineCard: ActivityCard = {
      id: "radar-etf-headline",
      connector: "research",
      kind: "trend",
      title: "Research Radar · Bitcoin news",
      summary: "Bitcoin ETF update",
      body: "• Bitcoin: Spot Bitcoin ETFs saw $2B in weekly inflows as institutional desks rotated capital",
      status: "open",
    };
    const charts = extractRadarChartsFromCard(headlineCard);
    expect(charts.length).toBe(0);

    const news = extractNewsFromCard(headlineCard, new Set());
    expect(news.length).toBe(1);
    expect(news[0]!.topic).toBe("Bitcoin");
  });

  it("renders WeatherBox, NewsBox, and RadarChartBox without nested liquid-glass when embedded", async () => {
    const btc = makeAsset("BTC", "Bitcoin", 89420, 3.42, 64.2);
    const weather = normalizeWeatherCardData({
      location: "Austin, US",
      temp_c: "24",
      feels_like_c: "24",
      condition: "Clear",
      humidity_pct: "40",
      wind_kmph: "10",
    })!;
    await act(async () => {
      root.render(
        createElement(
          "div",
          null,
          createElement(RadarChartBox, { assets: [btc], embedded: true }),
          createElement(WeatherBox, { weather, embedded: true }),
          createElement(NewsBox, {
            embedded: true,
            items: [
              {
                id: "n1",
                category: "Crypto",
                source: "Reuters",
                title: "Bitcoin climbs on spot demand",
                why: "ETF volume ticked up.",
                sentiment: "positive",
                topic: "Bitcoin",
                timeLabel: "1h ago",
              },
            ],
          }),
        ),
      );
    });
    expect(host.querySelectorAll(".liquid-glass").length).toBe(0);
    expect(host.querySelectorAll('[data-embedded="true"]').length).toBe(3);
  });

  it("renders Indian NSE share prices with INR currency symbol (₹)", async () => {
    const reliance = hydrateChartAsset({
      symbol: "RELIANCE.NS",
      name: "Reliance Industries",
      asset_class: "stock",
      currency: "INR",
      price: 2945.5,
      change_pct: 1.85,
      rsi: 59.2,
    })!;
    await act(async () => {
      root.render(createElement(RadarChartBox, { assets: [reliance], embedded: true }));
    });
    expect(host.textContent).toContain("₹2,946");
    expect(host.textContent).toContain("RELIANCE.NS");
  });

  it("detects live weather queries, extracts city, injects weather context, and executes watchman_tool calls", async () => {
    expect(detectPersonalToolNeeds("what is the wether in Mumbai today?").weather).toBe(true);
    expect(extractRequestedWeatherLocation("what is the weather in Mumbai today?")).toBe("Mumbai");
    expect(detectPersonalToolNeeds("check Reliance share price on NSE").research).toBe(true);

    const ctx = await fetchPersonalContextWithData(
      "What is the weather in Mumbai?",
      undefined,
      {
        fetchWeather: async (loc) => ({
          location: loc || "Mumbai",
          temp_c: "31",
          feels_like_c: "34",
          condition: "Humid & Partly Cloudy",
          humidity_pct: "72",
          wind_kmph: "14",
        }),
      },
    );
    expect(ctx.liveWeather?.location).toBe("Mumbai");
    expect(ctx.block).toContain("Live Weather (Mumbai)");
    expect(ctx.block).toContain("31°C");

    const extracted = extractWatchmanLiveToolCalls(
      '```watchman_tool\n{"tool":"get_weather","location":"Tokyo"}\n{"tool":"market_quote","query":"Reliance NSE","symbol":"RELIANCE.NS","category":"equity"}\n```',
    );
    expect(extracted.calls.length).toBe(2);
    const run = await runWatchmanLiveToolCalls(extracted.calls, {
      deps: {
        fetchWeather: async (loc) => ({
          location: loc || "Tokyo",
          temp_c: "12",
          feels_like_c: "11",
          condition: "Clear",
          humidity_pct: "50",
          wind_kmph: "9",
        }),
        fetchResearch: async () => [
          {
            source: "markets/yahoo",
            title: "Reliance Industries (RELIANCE.NS) Live Quote",
            summary: "Trading at 2945.50 INR (+1.85%)",
            metrics: { symbol: "RELIANCE.NS", price: 2945.5, currency: "INR" },
          },
        ],
      },
    });
    expect(run.executed).toEqual(["watchman_tool.get_weather", "watchman_tool.market_quote"]);
    expect(run.liveWeather?.location).toBe("Tokyo");
    expect(run.toolResultsBlock).toContain("Live Weather (Tokyo)");
    expect(run.toolResultsBlock).toContain("RELIANCE.NS");
  });

  it("routes SEC filings, PDFs & research docs to DocsBox (with doc icon) and never inside NewsBox", async () => {
    const visuals = buildChatVisualsFromTurn({
      userPrompt: "Check NVIDIA latest news and filings",
      researchRows: [
        {
          source: "news/trendkia",
          title: "NVIDIA expands AI inference cluster partnerships",
          summary: "Cloud providers boosted Blackwell deployments.",
          url: "https://trendkia.com/en/ai/nvidia-expands-ai-12345",
          metrics: {
            feed: "TrendKia",
            image_url: "https://trendkia.com/uploads/nvidia-12345.webp",
            what_it_means_for_you: "Faster enterprise AI rollouts keep GPU demand resilient.",
          },
        },
        {
          source: "edgar/sec",
          title: "NVIDIA Corp Form 10-K Annual Report",
          summary: "Annual filing",
          url: "https://www.sec.gov/Archives/edgar/data/1045810/000104581026000010/nvda-10k.htm",
          date: "2026-02-26",
        },
        {
          source: "docs/arxiv",
          title: "Efficient Post-Quantum Signatures Whitepaper",
          url: "https://arxiv.org/pdf/2601.12345.pdf",
          date: "2026-12-01",
        },
      ],
    });
    expect(visuals?.news?.length).toBe(1);
    expect(visuals?.news?.[0]?.source).toBe("TrendKia");
    expect(visuals?.news?.[0]?.imageUrl).toBe("https://trendkia.com/uploads/nvidia-12345.webp");
    expect(visuals?.docs?.length).toBe(2);
    expect(visuals?.docs?.[0]?.docType).toBe("SEC 10-K");
    expect(visuals?.docs?.[1]?.docType).toBe("PDF");

    await act(async () => {
      root.render(createElement(DocsBox, { items: visuals!.docs!, embedded: true }));
    });
    expect(host.querySelector('[data-docs-box="true"]')).not.toBeNull();
    expect(host.querySelectorAll('[data-doc-item]').length).toBe(2);
    expect(host.textContent).toContain("SEC 10-K");
    expect(host.textContent).toContain("PDF");
    const docFavicon = host.querySelector('[data-site-favicon="SEC EDGAR"]') as HTMLImageElement | null;
    expect(docFavicon?.getAttribute("src")).toBe("https://www.sec.gov/favicon.ico");

    await act(async () => {
      root.render(createElement(NewsBox, { items: visuals!.news!, embedded: true }));
    });
    const tkFavicon = host.querySelector('[data-site-favicon="TrendKia"]') as HTMLImageElement | null;
    expect(tkFavicon?.getAttribute("src")).toBe("https://trendkia.com/favicon.ico");
  });

  it("cleans noisy X notification chrome, extracts pbs.twimg.com images, and hides unreadable shells", () => {
    const junkCard: ActivityCard = {
      id: "x-junk",
      connector: "x",
      kind: "watch",
      title: "New post notifications for @user",
      summary: "",
      body: "New post notifications for @user\nShow more",
      status: "open",
    };
    expect(isCardReadableForUi(junkCard)).toBe(false);

    const imageOnlyCard: ActivityCard = {
      id: "x-img-only",
      connector: "x",
      kind: "watch",
      title: "Post from @meme",
      summary: "",
      body: "https://pbs.twimg.com/media/Gb99999?format=jpg&name=large #crypto",
      status: "open",
    };
    expect(isCardReadableForUi(imageOnlyCard)).toBe(false);

    const spamCard: ActivityCard = {
      id: "x-spam",
      connector: "x",
      kind: "watch",
      title: "Crypto Giveaway",
      summary: "",
      body: "Huge 100x gem airdrop! Follow + RT to win and join my telegram now!",
      status: "open",
    };
    expect(isCardReadableForUi(spamCard)).toBe(false);

    const realXCard: ActivityCard = {
      id: "x-real",
      connector: "x",
      kind: "watch",
      title: "Post from @vitalik",
      summary: "",
      body: "Replying to @dev\nPost-quantum roadmap update is live for all validators https://t.co/abc123\nhttps://pbs.twimg.com/media/Gb12345?format=jpg&name=large\n12K\nShow more",
      status: "open",
    };
    expect(isCardReadableForUi(realXCard)).toBe(true);
    const parsed = parseStructuredCard(realXCard);
    expect(parsed.imageUrls).toEqual(["https://pbs.twimg.com/media/Gb12345?format=jpg&name=large"]);
    expect(parsed.cleanBody).toBe("Post-quantum roadmap update is live for all validators");
    expect(cleanReadableSocialBody(realXCard.body, "x")).toBe("Post-quantum roadmap update is live for all validators");
  });

  it("renders separate tabs for TrendKia (Summary/Why/What it means/Comments) and other sources (Summary/Comments), plus TechCrunch/TNW favicon fallbacks", async () => {
    const tcUrls = siteFaviconUrls("https://techcrunch.com/2026/12/13/ai-chip-launch/", "TechCrunch");
    expect(tcUrls[0]).toBe("https://techcrunch.com/favicon.ico");
    expect(tcUrls).toContain("https://www.google.com/s2/favicons?domain=techcrunch.com&sz=64");
    expect(tcUrls).toContain("https://icons.duckduckgo.com/ip3/techcrunch.com.ico");

    const tnwUrls = siteFaviconUrls(undefined, "The Next Web");
    expect(tnwUrls[0]).toBe("https://thenextweb.com/favicon.ico");
    expect(tnwUrls).toContain("https://www.google.com/s2/favicons?domain=thenextweb.com&sz=64");

    await act(async () => {
      root.render(
        createElement(NewsBox, {
          embedded: true,
          items: [
            {
              id: "tk-1",
              category: "AI & Dev",
              source: "TrendKia",
              title: "Post-quantum crypto rollout",
              why: "Short summary text.",
              summary: "Short summary text.",
              whyItHappened: "NIST finalized PQC standards.",
              whatItMeans: "Exchanges are upgrading wallets.",
              qa: [{ q: "Is BTC affected?", a: "Exchanges are preparing migrations." }],
              comments: ["Community welcomes faster hardware wallet timelines."],
              sentiment: "positive",
              topic: "Crypto",
              timeLabel: "Live",
              url: "https://trendkia.com/en/crypto/pqc-1",
            },
            {
              id: "tc-1",
              category: "AI & Dev",
              source: "TechCrunch",
              title: "Startup raises $50M",
              why: "Venture round summary.",
              summary: "Venture round summary.",
              comments: ["HN readers note strong enterprise traction."],
              sentiment: "neutral",
              topic: "TechCrunch",
              timeLabel: "Live",
              url: "https://techcrunch.com/2026/12/13/startup-50m/",
            },
          ],
        }),
      );
    });

    const tkBlock = host.querySelector('[data-news-tabs="tk-1"]')!;
    const tkTabs = Array.from(tkBlock.querySelectorAll('[role="tab"]')).map((el) => el.getAttribute("data-news-tab"));
    expect(tkTabs).toEqual(["summary", "means", "why", "qa", "comments"]);
    expect(tkBlock.textContent).toContain("Short summary text.");
    expect(tkBlock.textContent).not.toContain("NIST finalized PQC standards.");

    await act(async () => {
      (tkBlock.querySelector('[data-news-tab="means"]') as HTMLButtonElement).click();
    });
    expect(tkBlock.textContent).toContain("Exchanges are upgrading wallets.");

    await act(async () => {
      (tkBlock.querySelector('[data-news-tab="why"]') as HTMLButtonElement).click();
    });
    expect(tkBlock.textContent).toContain("NIST finalized PQC standards.");

    await act(async () => {
      (tkBlock.querySelector('[data-news-tab="qa"]') as HTMLButtonElement).click();
    });
    expect(tkBlock.textContent).toContain("Is BTC affected?");
    expect(tkBlock.textContent).toContain("Exchanges are preparing migrations.");

    await act(async () => {
      (tkBlock.querySelector('[data-news-tab="comments"]') as HTMLButtonElement).click();
    });
    expect(tkBlock.textContent).toContain("Community welcomes faster hardware wallet timelines.");

    const tcBlock = host.querySelector('[data-news-tabs="tc-1"]')!;
    const tcTabs = Array.from(tcBlock.querySelectorAll('[role="tab"]')).map((el) => el.getAttribute("data-news-tab"));
    expect(tcTabs).toEqual(["summary", "comments"]);
    expect(tcBlock.textContent).toContain("Venture round summary.");
    expect(tcBlock.textContent).not.toContain("HN readers note");

    await act(async () => {
      (tcBlock.querySelector('[data-news-tab="comments"]') as HTMLButtonElement).click();
    });
    expect(tcBlock.textContent).toContain("HN readers note strong enterprise traction.");
  });

  it("retains visual card context in conversation history and detects zero-cost repeat requests", () => {
    const formatted = formatMessageForHistory({
      id: "m1",
      role: "assistant",
      text: "Here is your market overview.",
      at: 1,
      visualCards: {
        charts: [makeAsset("BTC-USD", "Bitcoin", 91000, 2.5, 60)],
        news: [
          {
            id: "n1",
            category: "Markets",
            source: "TrendKia",
            title: "Global indices edge higher",
            why: "Broad gains across Asia and Europe.",
            sentiment: "positive",
            topic: "Markets",
            timeLabel: "",
          },
        ],
      },
    });
    expect(formatted).toContain("Here is your market overview.");
    expect(formatted).toContain("Shown on screen");
    expect(formatted).toContain("BTC-USD");
    expect(formatted).toContain("Global indices edge higher");

    expect(isRepeatLastReplyRequest("repeat")).toBe(true);
    expect(isRepeatLastReplyRequest("pardon")).toBe(true);
    expect(isRepeatLastReplyRequest("tell again")).toBe(true);
    expect(isRepeatLastReplyRequest("say that again please")).toBe(true);
    expect(isRepeatLastReplyRequest("repert again")).toBe(true);
    expect(isRepeatLastReplyRequest("read again")).toBe(true);
    expect(isRepeatLastReplyRequest("repeat this benchmark with 5 tasks and push")).toBe(false);

    const last = findLastAssistantReply([
      { id: "u1", role: "user", text: "Hi", at: 1 },
      { id: "a1", role: "assistant", text: "First reply.", at: 2 },
      { id: "u2", role: "user", text: "What about gold?", at: 3 },
      { id: "a2", role: "assistant", text: "Gold is steady today.", at: 4 },
    ]);
    expect(last).toBe("Gold is steady today.");

    clearCardAudioRegistryForTests();
    registerCardAudioSummary(
      "radar-1",
      "Markets & Global Radar",
      "Global markets are steady and your tracked travel deals have fresh discounts.",
      ["research", "trend"],
      { preRecord: false },
    );
    expect(isPlayCardSummaryRequest("play summary")).toBe(true);
    expect(isPlayCardSummaryRequest("play that card")).toBe(true);
    expect(isPlayCardSummaryRequest("read the market summary")).toBe(true);
    expect(isPlayCardSummaryRequest("play the briefing audio")).toBe(true);
    expect(findMatchingCardAudio("play market summary")?.cardId).toBe("radar-1");
  });
});
