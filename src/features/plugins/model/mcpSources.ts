// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { mcp_sources, retired_mcp_sources } from "../../../../src-tauri/memory-engine.json";
import { loadProfile } from "../../profile/model/userProfile";
import { appLog } from "../../../shared/appLog";

/*
 * MCP sources (Settings › Plugins › MCP sources, `ui/McpSources.tsx`): news
 * servers Watchman asks, every hour, for headlines about the owner's
 * interests, so Incord Mini can bring them up (the owner, 2026-10-29: "add a
 * news MCP, mcp.trendkia.com, news about my interests, not every chat but
 * every hour, so it's more interactive"). Apart from the official Claude Code
 * plugins above them, which Incord Mini cannot use.
 *
 * The calls are the backend's (`src-tauri/src/mcp_sources.rs`). The refresh
 * rides the app's background tick (`app/hooks/useBackgroundTick.ts`,
 * `refreshNewsWhenDue`); the headlines go to the Chat window's local model
 * (`chat/ui/ChatPage.tsx` → `chat/model/chatPrompt.ts` plainChatTurns).
 */

export type McpSource = { id: string; label: string; url: string; enabled: boolean };

/**
 * One headline (`mcp_sources.rs` NewsItem), with its brief when it was read:
 * the article's summary, why it happened, what it means for the reader and
 * its first Q and A — never the whole article. A part it lacks is "".
 */
export type NewsItem = {
  title: string;
  url: string;
  category: string;
  topic: string;
  summary: string;
  why: string;
  forYou: string;
  question: string;
  answer: string;
  imageUrl?: string;
};

/** The last refresh: when, for which interests, and what came back. */
export type InterestNews = { at: number; topics: string[]; items: NewsItem[]; error?: string };

const SOURCES_KEY = "watchman.mcpSources";
const NEWS_KEY = "watchman.interestNews";
export const MCP_SOURCES_CHANGE_EVENT = "watchman:mcp-sources-change";
/** How often the headlines are fetched again. */
export const NEWS_EVERY_MS = 60 * 60 * 1000;

/** The list before the owner saved one: the settings file's, the one the engine wires. */
export const DEFAULT_MCP_SOURCES: readonly McpSource[] = mcp_sources.map((s) => ({
  id: s.name,
  label: s.label,
  url: s.url,
  enabled: s.enabled,
}));

/** An address no source may stay on, and what replaces it: the settings file's list. */
const RETIRED_URLS: Readonly<Record<string, string>> = Object.fromEntries(retired_mcp_sources.map((r) => [r.old, r.now]));

const withoutRetiredUrl = (source: McpSource): McpSource => ({ ...source, url: RETIRED_URLS[source.url] ?? source.url });

function isSource(value: unknown): value is McpSource {
  const s = value as Partial<McpSource> | null;
  return (
    typeof s?.id === "string" &&
    typeof s.label === "string" &&
    typeof s.url === "string" &&
    typeof s.enabled === "boolean"
  );
}

/** The saved sources; the settings file's list until the owner changes it. */
export function loadMcpSources(): McpSource[] {
  try {
    const raw = localStorage.getItem(SOURCES_KEY);
    if (raw == null) return DEFAULT_MCP_SOURCES.map((s) => ({ ...s }));
    const list: unknown = JSON.parse(raw);
    return Array.isArray(list) ? list.filter(isSource).map(withoutRetiredUrl) : DEFAULT_MCP_SOURCES.map((s) => ({ ...s }));
  } catch {
    return DEFAULT_MCP_SOURCES.map((s) => ({ ...s }));
  }
}

/**
 * The name a source's MCP server goes by in an agent's config: its id, with
 * anything a tool name (`mcp__<name>__<tool>`) cannot hold made "_".
 */
export function mcpServerName(id: string): string {
  return id.trim().replace(/[^A-Za-z0-9_-]/g, "_");
}

export function saveMcpSources(sources: readonly McpSource[]) {
  try {
    localStorage.setItem(SOURCES_KEY, JSON.stringify(sources));
  } catch {
    // Storage unavailable: the list lasts for this run only.
  }
  window.dispatchEvent(new Event(MCP_SOURCES_CHANGE_EVENT));
}

/** The tools a source offers, or why it could not be reached: the page's Test. */
export function testMcpSource(url: string): Promise<string[]> {
  return invoke<string[]>("mcp_source_tools", { url });
}

export function loadInterestNews(): InterestNews | null {
  try {
    const raw = JSON.parse(localStorage.getItem(NEWS_KEY) ?? "null") as InterestNews | null;
    return raw && typeof raw.at === "number" && Array.isArray(raw.items) && Array.isArray(raw.topics) ? raw : null;
  } catch {
    return null;
  }
}

function saveInterestNews(news: InterestNews) {
  try {
    localStorage.setItem(NEWS_KEY, JSON.stringify(news));
  } catch {
    // Storage unavailable: the next tick fetches again.
  }
}

/**
 * The headlines for the chat, in the order the backend gave them (one
 * interest after another), each with its brief as labelled lines so a small
 * model reads each part for what it is.
 */
export function interestHeadlines(news: InterestNews | null = loadInterestNews()): string[] {
  return (news?.items ?? []).map((item) => {
    const lines = [item.category ? `${item.title} (${item.category})` : item.title];
    const part = (label: string, text: string | undefined) => {
      if (text?.trim()) lines.push(`  ${label}: ${text.trim()}`);
    };
    part("Summary", item.summary);
    part("Why it happened", item.why);
    part("What it means for you", item.forYou);
    if (item.question?.trim() && item.answer?.trim()) lines.push(`  Q: ${item.question.trim()} A: ${item.answer.trim()}`);
    return lines.join("\n");
  });
}

const sameTopics = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((t, i) => t === b[i]);

/** The same names in any order: a source lists its categories in an order of its own that changes by the hour. */
const sameNames = (a: readonly string[], b: readonly string[]) => {
  const names = new Set(a);
  return names.size === new Set(b).size && b.every((name) => names.has(name));
};

const CATEGORIES_KEY = "watchman.newsCategories";
type MatchedCategories = { interests: string[]; offered: string[]; picked: string[] };

/**
 * Which of a source's own categories (`mcp_sources.rs` mcp_source_categories)
 * the owner's interests mean, by meaning rather than spelling (the owner,
 * 2026-10-29: "coding is technology, AI — why search 'Codig'"; "first check
 * the categories in trendkia, then match"). Incord Mini is asked one interest
 * at a time for the one category it is about: asked for all of them at once
 * it looped and named wrong ones ("technology, ai, middle-east, crypto, …"
 * for "Codig; wachig movies"), asked one at a time it answered "technology"
 * and "entertainment" (live, 2026-10-30). Only a name from the list counts,
 * the first it names. The answer is kept per set of interests and categories
 * once every interest was answered. With no local model, or no answer, that
 * interest gets none, and the source's latest news stands in when none has
 * any (`mcp_source_news`).
 */
export async function interestCategories(
  interests: readonly string[],
  offered: readonly string[],
  ask: (prompt: string) => Promise<string> = askIncordMini,
): Promise<string[]> {
  if (!interests.length || !offered.length) return [];
  try {
    const kept = JSON.parse(localStorage.getItem(CATEGORIES_KEY) ?? "null") as MatchedCategories | null;
    if (kept && sameTopics(kept.interests, [...interests]) && sameNames(kept.offered, offered)) return kept.picked;
  } catch {
    // Nothing kept: ask.
  }
  const picked: string[] = [];
  let answeredAll = true;
  let unavailableLocally = false;
  for (const interest of interests) {
    if (unavailableLocally) {
      const fallbackCat = firstNamed(interest.toLowerCase(), offered);
      if (fallbackCat && !picked.includes(fallbackCat)) picked.push(fallbackCat);
      continue;
    }
    const prompt =
      `News categories: ${offered.join(", ")}.\n` +
      `Which one of these categories is the interest "${interest}" about? Read it for what it means, even when misspelled. ` +
      "Answer with the one category name only.";
    let answer: string;
    try {
      answer = (await ask(prompt)).toLowerCase();
    } catch (reason) {
      const msg = String(reason);
      if (/isn't available on this computer|needs \d+\s*gb|not offered here/i.test(msg)) {
        // 8 GB Macs permanently cannot run Incord Mini; log once and fall back to keyword match.
        unavailableLocally = true;
        appLog("news.categories", `Incord Mini unavailable on this computer; using keyword matching (${msg})`);
        const fallbackCat = firstNamed(interest.toLowerCase(), offered);
        if (fallbackCat && !picked.includes(fallbackCat)) picked.push(fallbackCat);
        continue;
      }
      answeredAll = false;
      appLog("news.categories", `Incord Mini could not match ${JSON.stringify(interest)}: ${msg}`);
      continue;
    }
    const category = firstNamed(answer, offered);
    appLog("news.categories", `${JSON.stringify(interest)} → ${category ?? "none"}`);
    if (category && !picked.includes(category)) picked.push(category);
  }
  if (answeredAll) {
    try {
      localStorage.setItem(CATEGORIES_KEY, JSON.stringify({ interests: [...interests], offered: [...offered], picked }));
    } catch {
      // Storage unavailable: asked again next hour.
    }
  }
  return picked;
}

/** The category from `offered` that `answer` names first, as a whole name. */
function firstNamed(answer: string, offered: readonly string[]): string | undefined {
  let first: { at: number; category: string } | undefined;
  for (const category of offered) {
    const name = category.toLowerCase().replace(/[^a-z0-9]/g, "\\$&");
    const at = answer.search(new RegExp(`(^|[^a-z0-9])${name}($|[^a-z0-9])`));
    if (at >= 0 && (!first || at < first.at)) first = { at, category };
  }
  return first?.category;
}

/**
 * How long one category question may hold Incord Mini: a one-word answer,
 * asked in the background every hour, gives up well before a chat reply's
 * five minutes (`localText.ts` LOCAL_REPLY_TIMEOUT_MS).
 */
export const CATEGORY_TIMEOUT_MS = 120_000;

async function askIncordMini(prompt: string): Promise<string> {
  const { runLocalTextPrompt } = await import("../../../integrations/harness/providers/local/localText");
  return runLocalTextPrompt({ cwd: "", prompt, capTimeoutMs: CATEGORY_TIMEOUT_MS });
}

/** How many general headlines the refresh holds when the owner names no interests. */
const GENERAL_HEADLINES = 5;

/** What was last logged under each event: the same line is written once, not on every tick. */
const loggedOnce = new Map<string, string>();

function logOnce(event: string, detail: string) {
  if (loggedOnce.get(event) === detail) return;
  loggedOnce.set(event, detail);
  appLog(event, detail);
}

/**
 * Fetch the headlines for `interests` from every source switched on, unless
 * the last fetch for the same interests is under `NEWS_EVERY_MS` old. A failed
 * fetch keeps the headlines already held and notes why.
 */
export async function refreshInterestNews(interests: readonly string[], now = Date.now()): Promise<InterestNews | null> {
  const topics = interests.map((t) => t.trim()).filter(Boolean);
  const held = loadInterestNews();
  if (held && sameTopics(held.topics, topics) && now - held.at < NEWS_EVERY_MS) return held;
  const sources = loadMcpSources().filter((s) => s.enabled);
  if (!sources.length) {
    logOnce("news.skip", "no MCP source is switched on");
    return held;
  }
  // Every refresh says what it asked and what came back (the owner, 2026-10-29:
  // it had never once run, and nothing said so).
  loggedOnce.clear();
  const asked = topics.length ? `interests ${JSON.stringify(topics)}` : "no interests, the general top news";
  appLog("news.refresh", `${asked} from ${sources.map((s) => s.label).join(", ")}`);
  const items: NewsItem[] = [];
  const failures: string[] = [];
  for (const source of sources) {
    try {
      // News is never skipped for want of interests, and interests only rank it
      // (the owner, 2026-11-05): the source's general top news is always
      // fetched, and the articles on the interests, when there are any, go first.
      let found: NewsItem[] = [];
      let categories: string[] = [];
      if (topics.length) {
        const offered = await invoke<string[]>("mcp_source_categories", { url: source.url }).catch(() => []);
        categories = await interestCategories(topics, offered);
        found = await invoke<NewsItem[]>("mcp_source_news", { url: source.url, topics, categories });
      }
      // With interests the general news only fills in behind theirs, so its failure alone is not one.
      const general = await invoke<NewsItem[]>("mcp_source_latest", { url: source.url, topic: undefined, limit: GENERAL_HEADLINES }).catch(
        (reason: unknown) => {
          if (!topics.length) throw reason;
          return [] as NewsItem[];
        },
      );
      const taken = new Set(found.map((item) => item.url));
      appLog(
        "news.source",
        `${source.label}: ${found.length} on the interests (categories: ${categories.join(", ") || "none"}), ${general.length} general headlines`,
      );
      items.push(...found, ...general.filter((item) => !taken.has(item.url)));
    } catch (reason) {
      appLog("news.failed", `${source.label}: ${String(reason)}`);
      failures.push(`${source.label}: ${String(reason)}`);
    }
  }
  const error = failures.length ? failures.join("; ") : undefined;
  // Nothing new and something failed: keep what is held, and try again next hour.
  const next: InterestNews = items.length || !held ? { at: now, topics, items, error } : { ...held, at: now, error };
  saveInterestNews(next);
  return next;
}

let refreshing = false;

/** The background tick's ask (`useBackgroundTick.ts`): refresh when an hour has passed. Never throws. */
export async function refreshNewsWhenDue(): Promise<void> {
  if (refreshing) return;
  refreshing = true;
  try {
    // No profile, or one that cannot be read, still gets news: interests only decide which come first.
    const profile = await loadProfile().catch(() => null);
    await refreshInterestNews(profile?.status === "saved" ? profile.profile.interests : []);
  } catch (reason) {
    // The next tick tries again.
    appLog("news.failed", String(reason));
  } finally {
    refreshing = false;
  }
}
