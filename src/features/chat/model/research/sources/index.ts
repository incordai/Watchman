import type { WebSearch } from "../../webReader";
import type { SourceAdapter, SourceId } from "../types";
import { githubAdapter } from "./github";
import { hackerNewsAdapter } from "./hackernews";
import { polymarketAdapter } from "./polymarket";
import { redditAdapter } from "./reddit";
import { xWithoutConnector } from "./social";
import { webAdapter } from "./web";
import { youtubeAdapter } from "./youtube";
import type { Transcriber } from "./youtubeTranscript";

/*
 * The adapters pipeline.ts runs, one per source (types.ts `SourceAdapter`).
 * This is the only place that lists them: replacing a source with an
 * Inbrowse MCP tool is replacing its entry here with an adapter that calls
 * the tool. The web adapter needs a web search; without one it says so when
 * asked, and pipeline.ts names the web as skipped. Reddit, X and GitHub
 * through a connector are social.ts adapters, which research/stage.ts puts in
 * over these.
 */
export function defaultAdapters(opts: {
  webSearch?: (query: string) => Promise<WebSearch>;
  transcribe?: Transcriber;
}): Record<SourceId, SourceAdapter> {
  return {
    web: opts.webSearch ? webAdapter(opts.webSearch) : unavailable("web", "no web search on this machine"),
    reddit: redditAdapter,
    hackernews: hackerNewsAdapter,
    youtube: youtubeAdapter(opts.transcribe),
    polymarket: polymarketAdapter,
    github: githubAdapter,
    // X is read only through a connector (social.ts); research/stage.ts puts it in when one is picked.
    x: xWithoutConnector,
  };
}

/** A source that can't run here, saying why when asked to search. */
function unavailable(id: SourceId, why: string): SourceAdapter {
  return {
    id,
    followUps: false,
    async search() {
      throw new Error(why);
    },
  };
}
