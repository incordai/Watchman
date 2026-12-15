// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useMemo, useState } from "react";
import { openLink } from "../../browser/model/openLink";
import type { NewsCardItem, NewsQaItem, NewsSentiment } from "../model/chatCardsData";

export interface NewsBoxProps {
  items: NewsCardItem[];
  title?: string;
  onAskAboutNews?: (item: NewsCardItem) => void;
  /** Render seamlessly inside an existing card without creating a second nested box. */
  embedded?: boolean;
  /** Omit top divider when this embedded section is the first block in its container. */
  embeddedFirst?: boolean;
}

function sentimentBadge(s: NewsSentiment): { text: string; cls: string } {
  if (s === "positive") return { text: "▲ Positive", cls: "wm-dir-pill wm-dir-up" };
  if (s === "caution") return { text: "▼ Caution", cls: "wm-dir-pill wm-dir-down" };
  return { text: "• Neutral", cls: "wm-dir-pill wm-dir-neutral" };
}

function sourceMonogram(source: string): string {
  const parts = source.trim().split(/[\s/.-]+/).filter(Boolean);
  if (parts.length === 0) return "N";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

const FAVICON_CACHE_KEY = "watchman.favicons.v1";
const FAVICON_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const memoryFaviconCache = new Map<string, string>();
let faviconCacheLoaded = false;

const KNOWN_SOURCE_DOMAINS: Readonly<Record<string, string>> = {
  trendkia: "trendkia.com",
  techcrunch: "techcrunch.com",
  "the next web": "thenextweb.com",
  tnw: "thenextweb.com",
  cryptoslate: "cryptoslate.com",
  coindesk: "coindesk.com",
  cointelegraph: "cointelegraph.com",
  decrypt: "decrypt.co",
  "the block": "theblock.co",
  reuters: "reuters.com",
  bloomberg: "bloomberg.com",
  cnbc: "cnbc.com",
  "yahoo finance": "finance.yahoo.com",
  yahoo: "finance.yahoo.com",
  "the verge": "theverge.com",
  wired: "wired.com",
  "ars technica": "arstechnica.com",
  "hacker news": "news.ycombinator.com",
  github: "github.com",
  reddit: "reddit.com",
  x: "x.com",
  twitter: "x.com",
  "sec edgar": "sec.gov",
  sec: "sec.gov",
  bbc: "bbc.com",
  "financial times": "ft.com",
  wsj: "wsj.com",
  forbes: "forbes.com",
  "business insider": "businessinsider.com",
  engadget: "engadget.com",
  venturebeat: "venturebeat.com",
};

function loadFaviconCache(): void {
  if (faviconCacheLoaded) return;
  faviconCacheLoaded = true;
  try {
    const raw = localStorage.getItem(FAVICON_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, { url?: string; at?: number }>;
    const now = Date.now();
    for (const [host, entry] of Object.entries(parsed)) {
      if (entry && typeof entry.url === "string" && typeof entry.at === "number" && now - entry.at < FAVICON_CACHE_TTL_MS) {
        memoryFaviconCache.set(host, entry.url);
      }
    }
  } catch {
    // Storage unavailable in restricted/test environments.
  }
}

function rememberFavicon(host: string, resolvedUrl: string): void {
  if (!host || !resolvedUrl) return;
  memoryFaviconCache.set(host, resolvedUrl);
  try {
    const raw = localStorage.getItem(FAVICON_CACHE_KEY);
    const parsed: Record<string, { url: string; at: number }> = raw ? JSON.parse(raw) : {};
    parsed[host] = { url: resolvedUrl, at: Date.now() };
    const entries = Object.entries(parsed).slice(-200);
    localStorage.setItem(FAVICON_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Ignore quota/storage errors.
  }
}

function resolveFaviconHost(url?: string, source?: string): { host: string; origin: string } | null {
  if (url) {
    try {
      const parsed = new URL(url);
      if ((parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.hostname) {
        return { host: parsed.hostname.toLowerCase(), origin: parsed.origin };
      }
    } catch {
      // Fall back to known source domain map.
    }
  }
  const key = (source ?? "").trim().toLowerCase();
  if (key) {
    const known = KNOWN_SOURCE_DOMAINS[key] ?? Object.entries(KNOWN_SOURCE_DOMAINS).find(([k]) => key.includes(k))?.[1];
    if (known) return { host: known, origin: `https://${known}` };
    if (/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(key)) {
      return { host: key, origin: `https://${key}` };
    }
  }
  return null;
}

export function siteFaviconUrls(url?: string, source?: string): string[] {
  const info = resolveFaviconHost(url, source);
  if (!info) return [];
  loadFaviconCache();
  const cached = memoryFaviconCache.get(info.host);
  const candidates = [
    ...(cached ? [cached] : []),
    `${info.origin}/favicon.ico`,
    `${info.origin}/apple-touch-icon.png`,
    `https://www.google.com/s2/favicons?domain=${encodeURIComponent(info.host)}&sz=64`,
    `https://icons.duckduckgo.com/ip3/${encodeURIComponent(info.host)}.ico`,
  ];
  return Array.from(new Set(candidates));
}

export function SiteFavicon({
  url,
  source,
  size = "xs",
  fallback,
}: {
  url?: string;
  source: string;
  size?: "xs" | "md";
  fallback?: React.ReactNode;
}) {
  const info = useMemo(() => resolveFaviconHost(url, source), [url, source]);
  const candidates = useMemo(() => siteFaviconUrls(url, source), [url, source]);
  const [attempt, setAttempt] = useState(0);
  const src = candidates[attempt];

  if (!src) {
    if (fallback !== undefined) return <>{fallback}</>;
    return size === "md" ? (
      <div className="wm-source-badge" title={source}>
        {sourceMonogram(source)}
      </div>
    ) : null;
  }

  return (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      loading="lazy"
      referrerPolicy="no-referrer"
      data-site-favicon={source}
      className={size === "md" ? "wm-source-favicon-lg" : "wm-source-favicon"}
      onLoad={(e) => {
        if (e.currentTarget.naturalWidth > 0 && info?.host) {
          rememberFavicon(info.host, src);
        }
      }}
      onError={() => setAttempt((prev) => prev + 1)}
    />
  );
}

type NewsTabKey = "summary" | "means" | "why" | "qa" | "comments";

interface NewsTabEntry {
  key: NewsTabKey;
  label: string;
  body?: string;
  qa?: NewsQaItem[];
  comments?: string[];
}

function buildNewsItemTabs(item: NewsCardItem): NewsTabEntry[] {
  const isTrendKia = /trendkia/i.test(item.source) || /trendkia\.com/i.test(item.url ?? "");
  const summaryText = item.summary?.trim() || (!item.whyItHappened && !item.whatItMeans ? item.why?.trim() : "") || "";
  const meansText = item.whatItMeans?.trim() || "";
  const whyText = item.whyItHappened?.trim() || "";
  const qa = (item.qa ?? []).filter((entry) => entry.a.trim().length > 0);
  const comments = (item.comments ?? []).map((c) => c.trim()).filter(Boolean);

  const tabs: NewsTabEntry[] = [];
  if (summaryText) tabs.push({ key: "summary", label: "Summary", body: summaryText });
  if (isTrendKia || meansText) {
    if (meansText && meansText !== summaryText) {
      tabs.push({ key: "means", label: "What it means", body: meansText });
    }
  }
  if (isTrendKia || whyText) {
    if (whyText && whyText !== summaryText && whyText !== meansText) {
      tabs.push({ key: "why", label: "Why it happened", body: whyText });
    }
  }
  if (qa.length > 0) {
    tabs.push({
      key: "qa",
      label: qa.length > 1 ? `Q&A (${qa.length})` : "Q&A",
      qa,
    });
  }
  if (comments.length > 0) {
    tabs.push({
      key: "comments",
      label: comments.length > 1 ? `Comments (${comments.length})` : "Comments",
      comments,
    });
  }
  if (tabs.length === 0 && item.why?.trim()) {
    tabs.push({ key: "summary", label: "Summary", body: item.why.trim() });
  }
  return tabs;
}

function NewsItemTabbedBody({ item }: { item: NewsCardItem }) {
  const tabs = useMemo(() => buildNewsItemTabs(item), [item]);
  const [activeKey, setActiveKey] = useState<NewsTabKey>(() => tabs[0]?.key ?? "summary");
  if (tabs.length === 0) return null;
  const active = tabs.find((t) => t.key === activeKey) ?? tabs[0]!;

  return (
    <div className="mt-1" data-news-tabs={item.id}>
      {tabs.length > 1 ? (
        <div
          className="mb-1 flex flex-wrap items-center gap-0.5 border-b border-content/10 pb-0.5"
          role="tablist"
          aria-label={`${item.source} details`}
        >
          {tabs.map((tab) => {
            const isSelected = tab.key === active.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={isSelected}
                data-news-tab={tab.key}
                className={`px-2 py-0.5 text-[10.5px] leading-tight transition-colors border-b-2 -mb-[3px] ${
                  isSelected
                    ? "border-accent text-accent font-semibold"
                    : "border-transparent text-content/55 hover:text-content/85"
                }`}
                onClick={() => setActiveKey(tab.key)}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      ) : null}
      {active.qa ? (
        <div className="space-y-1 text-[11px] leading-snug text-content/70" data-news-panel="qa">
          {active.qa.map((entry, idx) => (
            <div key={idx} className="break-words">
              <span className="font-semibold text-content/85">Q: {entry.q}</span>
              <div>{entry.a}</div>
            </div>
          ))}
        </div>
      ) : active.comments ? (
        <ul className="space-y-0.5 text-[11px] leading-snug text-content/65" data-news-panel="comments">
          {active.comments.map((c, idx) => (
            <li key={idx} className="break-words">
              • {c}
            </li>
          ))}
        </ul>
      ) : active.body ? (
        <p className="break-words text-[11.5px] leading-snug text-content/65" data-news-panel={active.key}>
          {active.body}
        </p>
      ) : null}
    </div>
  );
}

export function NewsBox({
  items,
  title = "News & Signals",
  onAskAboutNews,
  embedded = false,
  embeddedFirst = false,
}: NewsBoxProps) {
  const categories = useMemo(() => {
    const order = ["Crypto", "Markets", "AI & Dev", "Travel", "Deals", "Lifestyle", "World", "X", "Reddit"];
    const uniq = Array.from(new Set(items.map((i) => i.category).filter(Boolean)));
    uniq.sort((a, b) => {
      const ia = order.indexOf(a);
      const ib = order.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });
    return uniq.length > 1 ? ["All", ...uniq] : [];
  }, [items]);

  const [activeCategory, setActiveCategory] = useState<string>("All");
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const visible = useMemo(
    () =>
      activeCategory === "All"
        ? items
        : items.filter((item) => item.category === activeCategory),
    [items, activeCategory],
  );

  if (items.length === 0) return null;

  const boxClass = embedded
    ? `wm-news-box is-embedded${embeddedFirst ? " is-embedded-first" : ""}`
    : "wm-news-box liquid-glass";

  return (
    <section
      className={boxClass}
      aria-label={title}
      data-news-box="true"
      data-embedded={embedded ? "true" : "false"}
    >
      {!embedded || categories.length > 0 ? (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          {!embedded ? (
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-[0.04em] text-content/80">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M4 5h12v14H6a2 2 0 0 1-2-2V5Z" />
                <path d="M16 9h4v8a2 2 0 0 1-2 2h-2" />
                <line x1="8" y1="9" x2="12" y2="9" />
                <line x1="8" y1="13" x2="12" y2="13" />
              </svg>
              <span>{title}</span>
              <span className="font-mono text-[10px] font-normal text-content/50">
                {visible.length}
              </span>
            </div>
          ) : null}

          {categories.length > 0 ? (
            <div className="flex flex-wrap gap-1" role="group" aria-label="Filter news category">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={`btn btn-ghost btn-xs${activeCategory === cat ? " text-accent font-semibold bg-accent/10" : ""}`}
                  aria-pressed={activeCategory === cat}
                  onClick={() => setActiveCategory(cat)}
                >
                  {cat}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        {visible.map((item) => {
          const badge = sentimentBadge(item.sentiment);
          const showThumb = Boolean(item.imageUrl && !brokenImages[item.id]);
          return (
            <article key={item.id} className="wm-news-item" data-news-item="true">
              {showThumb ? (
                <img
                  src={item.imageUrl}
                  alt={item.title}
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="wm-news-thumb"
                  data-news-thumb={item.id}
                  onError={() =>
                    setBrokenImages((prev) => (prev[item.id] ? prev : { ...prev, [item.id]: true }))
                  }
                />
              ) : (
                <div className="wm-source-badge" title={item.source}>
                  <SiteFavicon
                    url={item.url}
                    source={item.source}
                    size="md"
                    fallback={sourceMonogram(item.source)}
                  />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="mb-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-content/55">
                  <SiteFavicon url={item.url} source={item.source} size="xs" />
                  <span className="font-medium text-content/75">{item.source}</span>
                  {item.timeLabel && item.timeLabel !== "Today" && item.timeLabel !== "Live" ? (
                    <>
                      <span>·</span>
                      <span>{item.timeLabel}</span>
                    </>
                  ) : null}
                  {item.topic && item.topic.toLowerCase() !== item.source.toLowerCase() ? (
                    <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-accent">
                      {item.topic}
                    </span>
                  ) : null}
                  <span className={badge.cls}>{badge.text}</span>
                </div>
                {item.url ? (
                  <a
                    href={item.url}
                    onClick={(event) => {
                      event.preventDefault();
                      void openLink(item.url!);
                    }}
                    className="block break-words text-[12.5px] font-semibold leading-snug text-content hover:underline"
                  >
                    {item.title}
                  </a>
                ) : (
                  <div className="break-words text-[12.5px] font-semibold leading-snug text-content">
                    {item.title}
                  </div>
                )}
                <NewsItemTabbedBody item={item} />
              </div>
              {onAskAboutNews ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs shrink-0 self-center"
                  onClick={() => onAskAboutNews(item)}
                >
                  Ask
                </button>
              ) : null}
            </article>
          );
        })}
      </div>
    </section>
  );
}
