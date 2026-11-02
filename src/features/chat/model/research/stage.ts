import type { Finding } from "../research";
import type { WebReader } from "../webReader";
import { readerFetcher } from "./fetcher";
import { communityFindings } from "./findings";
import { researchCommunity, type CommunityResult } from "./pipeline";
import type { ResearchSettings } from "./researchSettings";
import { listConnectors, type Connector } from "../../../spaces/model/connectors";
import { CONNECTOR_SOURCES, type ConnectorSource } from "./researchSettings";
import { githubAdapter } from "./sources/github";
import { redditAdapter } from "./sources/reddit";
import { socialAdapter, type SocialCall } from "./sources/social";
import { webApiAdapter, type WebApiCall } from "./sources/webApi";
import { planTopic } from "./topic";
import { SOURCE_IDS, SOURCE_NAMES, type RawFetcher, type SourceAdapter, type SourceId } from "./types";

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
  /** Replaces reading Settings › Connectors (tests). */
  connectorList?: () => Promise<Connector[]>;
  /** Replaces the Rust call a connector's social search makes (sources/social.ts; tests). */
  socialCall?: SocialCall;
  now?: number;
};

/** Each site's public adapter, which answers when its connector can't (none for X). */
const PUBLIC_ROUTE: Record<ConnectorSource, SourceAdapter | null> = {
  reddit: redditAdapter,
  github: githubAdapter,
  x: null,
};

/**
 * Social adapters (sources/social.ts) for the sites Settings › Research reads
 * through a connector, by the connectors that still exist; a removed one
 * leaves its site on the public route. Only ids, labels and the way each
 * signs in are used here: secrets stay with connectors.rs.
 */
export async function connectorAdapters(
  stage: CommunityStage,
  onNotice?: (message: string) => void,
): Promise<Partial<Record<SourceId, SourceAdapter>>> {
  const { settings } = stage;
  const wanted = CONNECTOR_SOURCES.filter((site) => settings.sources[site] && settings.connectors[site]);
  if (!wanted.length) return {};
  const known = await (stage.connectorList ?? listConnectors)().catch(() => [] as Connector[]);
  const adapters: Partial<Record<SourceId, SourceAdapter>> = {};
  for (const site of wanted) {
    const connector = known.find((c) => c.id === settings.connectors[site] && c.kind === site);
    if (!connector) continue;
    adapters[site] = socialAdapter(
      site,
      { id: connector.id, label: connector.label, auth: connector.auth },
      PUBLIC_ROUTE[site],
      { call: stage.socialCall, onNotice },
    );
  }
  return adapters;
}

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
  /** Hears a paid web search's or a connector's refusal (bad key, no credits, log in again, rate limit), naming it. */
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
  const adapters: Partial<Record<SourceId, SourceAdapter>> = {
    // Reddit, X and GitHub through the connectors Settings picked; the rest as they were.
    ...(await connectorAdapters(opts.stage, opts.onNotice)),
  };
  // The paid provider takes the web source's place.
  if (paidWeb) {
    adapters.web = webApiAdapter(paidWeb, {
      call: opts.stage.webApi,
      allowPaid: settings.allowPaid[paidWeb] === true,
      store: opts.stage.usageStore,
    });
  }
  const result = await researchCommunity({
    plan: planTopic(opts.plannedTopic, opts.question, settings.depth),
    settings,
    fetchRaw: fetchRaw ?? NO_READER,
    webSearch: opts.reader?.search,
    adapters,
    now,
    signal: opts.signal,
  });
  const web = result.outcomes.find((o) => o.source === "web");
  if (paidWeb && web?.status === "skipped") opts.onNotice?.(web.reason);
  return { findings: communityFindings(result, now), result };
}
