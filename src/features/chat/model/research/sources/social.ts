import { invoke } from "@tauri-apps/api/core";
import type { ConnectorAuth } from "../../../../spaces/model/connectors";
import { connectorLimits } from "../../../../spaces/model/connectorLimits";
import { arr, obj } from "../fetcher";
import { cleanText, count, safeUrl, TEXT_CHARS, TITLE_CHARS } from "../text";
import type { ResearchItem, SourceAdapter, SourceContext } from "../types";
import { inWindow } from "../window";
import { countWord, log1p, logScale, words } from "./rating";

/*
 * Reddit, X and GitHub through the connector Settings › Research picked
 * (Settings › Connectors): one `SourceAdapter` (types.ts) that asks
 * src-tauri/src/social_calls.rs (`connector_social_search`) to search with
 * Inbrowse's `social_search` tool, handing it the connector's API keys or its
 * log-in for that call only. The answer carries no secret.
 *
 * Inbrowse's social tools come with v0.3.0: until the running Inbrowse lists
 * them, the answer starts with `inbrowse_no_social` and the source's public
 * adapter (reddit.ts, github.ts) answers instead, as before. A refusal naming
 * the connector (log in again, rate limited, quota used up, blocked) is heard
 * by `onNotice` and the public route answers too, where there is one; X has
 * none, so X is skipped and the refusal named.
 *
 * Inbrowse's answer, as its contract names it: `{ auth: "api" | "cookies" |
 * "anonymous", items: [{ url, title, text, date, where, engagement: { score,
 * comments, views, reactions } }], warnings: [] }`.
 */

export type SocialSource = "reddit" | "x" | "github";

/** The chosen connector, as research knows it: never a secret. */
export type ResearchConnector = { id: string; label: string; auth: ConnectorAuth };

export type SocialCall = (
  connectorId: string,
  source: SocialSource,
  query: string,
  sinceDays: number,
  limit: number,
) => Promise<string>;

export const rustSocialSearch: SocialCall = (connectorId, source, query, sinceDays, limit) =>
  invoke<string>("connector_social_search", { connectorId, source, query, sinceDays, limit });

/** Starts the error social_calls.rs gives when Inbrowse has no social tools here. */
export const NO_SOCIAL = "inbrowse_no_social";

const QUALITY: Record<SocialSource, number> = { reddit: 0.6, x: 0.6, github: 0.75 };
/** Each site's "very high" engagement on the log scale (see rating.ts). */
const REF: Record<SocialSource, number> = { reddit: 7.6, x: 9.2, github: 9.2 };

/** Inbrowse's items as research items, inside the window only. */
export function parseSocial(source: SocialSource, body: string, query: string, now: number, days: number): ResearchItem[] {
  let answer: Record<string, unknown>;
  try {
    answer = obj(JSON.parse(body));
  } catch {
    throw new Error("Inbrowse did not answer with data");
  }
  const items: ResearchItem[] = [];
  for (const raw of arr(answer.items)) {
    const item = obj(raw);
    const url = safeUrl(item.url);
    const title = cleanText(item.title, TITLE_CHARS) || cleanText(item.text, TITLE_CHARS);
    const date = typeof item.date === "string" ? item.date : null;
    if (!url || !title || !inWindow(date, now, days)) continue;
    const e = obj(item.engagement);
    const score = count(e.score);
    const comments = count(e.comments);
    const reactions = count(e.reactions);
    const views = count(e.views);
    items.push({
      source,
      url,
      title,
      text: cleanText(item.text, TEXT_CHARS),
      date,
      engagement: { score, comments, reactions, views },
      audience: logScale(0.6 * log1p((score ?? 0) + (reactions ?? 0)) + 0.4 * log1p(comments), REF[source]),
      quality: QUALITY[source],
      thread: source !== "github",
      stats: words(
        countWord(score, source === "reddit" ? "upvotes" : "likes"),
        countWord(reactions, "reactions"),
        countWord(comments, source === "x" ? "replies" : "comments"),
        countWord(views, "views"),
      ),
      where: cleanText(item.where, 100) || undefined,
      query,
      rank: items.length,
    });
  }
  return items;
}

/**
 * The adapter for `source` through `connector`, with the source's public
 * adapter as `fallback` (none for X).
 */
export function socialAdapter(
  source: SocialSource,
  connector: ResearchConnector,
  fallback: SourceAdapter | null,
  options: { call?: SocialCall; onNotice?: (message: string) => void } = {},
): SourceAdapter {
  const call = options.call ?? rustSocialSearch;
  const limits = connectorLimits(source, connector.auth);
  const reach = (days: number) => (limits?.maxDays ? Math.min(days, limits.maxDays) : days);
  const publicOr = async (why: string, query: string, ctx: SourceContext) => {
    if (fallback) return fallback.search(query, ctx);
    throw new Error(why);
  };
  return {
    id: source,
    followUps: fallback?.followUps ?? true,
    identity: fallback?.identity?.bind(fallback),
    enrichSlots: fallback?.enrichSlots,
    enrich: fallback?.enrich?.bind(fallback),
    coverage: (days) =>
      reach(days) < days ? `${connector.label} searches back ${reach(days)} days at most, so it covered ${reach(days)} of the ${days} days` : null,
    async search(query, ctx) {
      let body: string;
      try {
        body = await call(connector.id, source, query, reach(ctx.sinceDays), ctx.limit);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (message.startsWith(NO_SOCIAL)) {
          return publicOr("needs Inbrowse's social tools, which come with Inbrowse v0.3.0", query, ctx);
        }
        options.onNotice?.(message);
        return publicOr(message, query, ctx);
      }
      return parseSocial(source, body, query, ctx.now, ctx.sinceDays).slice(0, ctx.limit);
    },
  };
}

/** X with no connector chosen: X is read only through one. */
export const xWithoutConnector: SourceAdapter = {
  id: "x",
  followUps: true,
  async search() {
    throw new Error("needs an X connector, picked in Settings › Research");
  },
};
