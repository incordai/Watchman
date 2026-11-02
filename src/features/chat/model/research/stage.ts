import type { Finding } from "../research";
import type { WebReader } from "../webReader";
import { readerFetcher } from "./fetcher";
import { communityFindings } from "./findings";
import { researchCommunity, type CommunityResult } from "./pipeline";
import type { ResearchSettings } from "./researchSettings";
import { webApiAdapter, type WebApiCall } from "./sources/webApi";
import { planTopic } from "./topic";
import { SOURCE_IDS, SOURCE_NAMES, type RawFetcher } from "./types";

/*
 * The last-30-days stage as research.ts `research` runs it, beside the
 * planned tasks: the planner's topic (research.ts `parsePlan`) split by
 * topic.ts, the sources Settings › Research turned on searched by
 * pipeline.ts, and the result worded as findings by findings.ts. When
 * Settings names a paid web search (webProviders.ts), its adapter
 * (sources/webApi.ts) takes the web source's place. Without this machine's
 * web reader the other sources are skipped and named; with no reader and no
 * paid web search, the stage is one failed finding saying why.
 *
 * Siblings that also research: the planned tasks (webReader.ts `readTask`),
 * the model workers with web tools (research.ts `workerPrompt`), and the
 * memory engine's own headless agent (incord-memory-service local_agent.rs,
 * WebSearch/WebFetch), which drafts for the engine's chat and proxy and
 * shares nothing with this stage but the saved findings it may read.
 */

export type CommunityStage = {
  settings: ResearchSettings;
  /** Replaces the reader's raw fetch (tests, or another fetch path such as Inbrowse's own). */
  fetchRaw?: RawFetcher;
  /** Replaces the Rust call a paid web search makes (sources/webApi.ts; tests). */
  webApi?: WebApiCall;
  /** Where a paid web search's usage is counted (tests); this browser's storage by default. */
  usageStore?: Pick<Storage, "getItem" | "setItem"> | null;
  now?: number;
};

/** The raw fetch without this machine's web reader: each source that needs it is skipped, and says why. */
const NO_READER: RawFetcher = async () => {
  throw new Error("needs this machine's web reader, which is not installed");
};

/** What the status line names while the stage runs. */
export function stageLabel(settings: ResearchSettings): string {
  const names = SOURCE_IDS.filter((id) => settings.sources[id]).map((id) => SOURCE_NAMES[id]);
  return `Last ${settings.windowDays} days on ${names.join(", ")}`;
}

/** Whether any source is on: with none, the stage does not run at all. */
export function stageWanted(stage: CommunityStage | undefined): stage is CommunityStage {
  return !!stage && SOURCE_IDS.some((id) => stage.settings.sources[id]);
}

export async function runCommunityStage(opts: {
  stage: CommunityStage;
  question: string;
  plannedTopic: string | null;
  reader?: WebReader;
  signal?: AbortSignal;
  /** Hears a paid web search's refusal (bad key, no credits, rate limit), naming the provider. */
  onNotice?: (message: string) => void;
}): Promise<{ findings: Finding[]; result: CommunityResult | null }> {
  const { settings } = opts.stage;
  const task = stageLabel(settings);
  const paidWeb = settings.webSearch === "builtin" ? null : settings.webSearch;
  const fetchRaw = opts.stage.fetchRaw ?? (opts.reader ? readerFetcher : null);
  // With neither the reader nor a paid web search, nothing at all can be searched.
  if (!fetchRaw && !(paidWeb && settings.sources.web)) {
    return {
      findings: [{ task, text: "Not searched: this needs this machine's web reader, which is not installed.", failed: true }],
      result: null,
    };
  }
  const now = opts.stage.now ?? Date.now();
  const result = await researchCommunity({
    plan: planTopic(opts.plannedTopic, opts.question, settings.depth),
    settings,
    fetchRaw: fetchRaw ?? NO_READER,
    webSearch: opts.reader?.search,
    // The paid provider takes the web source's place; every other source is as it was.
    adapters: paidWeb
      ? {
          web: webApiAdapter(paidWeb, {
            call: opts.stage.webApi,
            allowPaid: settings.allowPaid[paidWeb] === true,
            store: opts.stage.usageStore,
          }),
        }
      : undefined,
    now,
    signal: opts.signal,
  });
  const web = result.outcomes.find((o) => o.source === "web");
  if (paidWeb && web?.status === "skipped") opts.onNotice?.(web.reason);
  return { findings: communityFindings(result, now), result };
}
