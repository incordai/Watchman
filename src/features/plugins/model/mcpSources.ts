import { invoke } from "@tauri-apps/api/core";
import { loadProfile } from "../../profile/model/userProfile";

/*
 * MCP sources (Settings › Plugins › MCP sources, `ui/McpSources.tsx`): news
 * servers Watchman asks, every hour, for headlines about the owner's
 * interests, so Incord Mini can bring them up (the owner, 2026-10-29: "add a
 * news MCP, mcp.trendkia.com, news about my interests, not every chat but
 * every hour, so it's more interactive"). Apart from the official Claude Code
 * plugins above them, which Incord Mini cannot use.
 *
 * The calls are the backend's (`src-tauri/src/mcp_sources.rs`). The refresh
 * rides the app's background tick (`app/hooks/useAutomationRuns.ts`,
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
};

/** The last refresh: when, for which interests, and what came back. */
export type InterestNews = { at: number; topics: string[]; items: NewsItem[]; error?: string };

const SOURCES_KEY = "watchman.mcpSources";
const NEWS_KEY = "watchman.interestNews";
export const MCP_SOURCES_CHANGE_EVENT = "watchman:mcp-sources-change";
/** How often the headlines are fetched again. */
export const NEWS_EVERY_MS = 60 * 60 * 1000;

export const DEFAULT_MCP_SOURCES: readonly McpSource[] = [
  { id: "trendkia", label: "TrendKia news", url: "https://mcp.trendkia.com/mcp", enabled: true },
];

function isSource(value: unknown): value is McpSource {
  const s = value as Partial<McpSource> | null;
  return (
    typeof s?.id === "string" &&
    typeof s.label === "string" &&
    typeof s.url === "string" &&
    typeof s.enabled === "boolean"
  );
}

/** The saved sources; TrendKia until the owner changes the list. */
export function loadMcpSources(): McpSource[] {
  try {
    const raw = localStorage.getItem(SOURCES_KEY);
    if (raw == null) return DEFAULT_MCP_SOURCES.map((s) => ({ ...s }));
    const list: unknown = JSON.parse(raw);
    return Array.isArray(list) ? list.filter(isSource) : DEFAULT_MCP_SOURCES.map((s) => ({ ...s }));
  } catch {
    return DEFAULT_MCP_SOURCES.map((s) => ({ ...s }));
  }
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

/**
 * Fetch the headlines for `interests` from every source switched on, unless
 * the last fetch for the same interests is under `NEWS_EVERY_MS` old. A failed
 * fetch keeps the headlines already held and notes why.
 */
export async function refreshInterestNews(interests: readonly string[], now = Date.now()): Promise<InterestNews | null> {
  const topics = interests.map((t) => t.trim()).filter(Boolean);
  const held = loadInterestNews();
  if (!topics.length) return held;
  if (held && sameTopics(held.topics, topics) && now - held.at < NEWS_EVERY_MS) return held;
  const sources = loadMcpSources().filter((s) => s.enabled);
  if (!sources.length) return held;
  const items: NewsItem[] = [];
  const failures: string[] = [];
  for (const source of sources) {
    try {
      items.push(...(await invoke<NewsItem[]>("mcp_source_news", { url: source.url, topics })));
    } catch (reason) {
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

/** The background tick's ask (`useAutomationRuns.ts`): refresh when an hour has passed. Never throws. */
export async function refreshNewsWhenDue(): Promise<void> {
  if (refreshing) return;
  refreshing = true;
  try {
    const profile = await loadProfile();
    if (profile.status === "saved") await refreshInterestNews(profile.profile.interests);
  } catch {
    // The next tick tries again.
  } finally {
    refreshing = false;
  }
}
