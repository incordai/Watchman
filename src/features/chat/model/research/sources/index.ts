import type { WebSearch } from "../../webReader";
import type { SourceAdapter, SourceId } from "../types";
import { githubAdapter } from "./github";
import { hackerNewsAdapter } from "./hackernews";
import { polymarketAdapter } from "./polymarket";
import { redditAdapter } from "./reddit";
import { webAdapter } from "./web";
import { youtubeAdapter } from "./youtube";
import type { Transcriber } from "./youtubeTranscript";

/*
 * The adapters pipeline.ts runs, one per source (types.ts `SourceAdapter`).
 * This is the only place that lists them: replacing a source with an
 * Inbrowse MCP tool is replacing its entry here with an adapter that calls
 * the tool. The web adapter needs a web search; without one it is absent and
 * pipeline.ts names the web as skipped.
 */
export function defaultAdapters(opts: {
  webSearch?: (query: string) => Promise<WebSearch>;
  transcribe?: Transcriber;
}): Partial<Record<SourceId, SourceAdapter>> {
  return {
    ...(opts.webSearch ? { web: webAdapter(opts.webSearch) } : {}),
    reddit: redditAdapter,
    hackernews: hackerNewsAdapter,
    youtube: youtubeAdapter(opts.transcribe),
    polymarket: polymarketAdapter,
    github: githubAdapter,
  };
}
