import type { Finding } from "../research";
import type { WebReader } from "../webReader";
import { readerFetcher } from "./fetcher";
import { communityFindings } from "./findings";
import { researchCommunity, type CommunityResult } from "./pipeline";
import type { ResearchSettings } from "./researchSettings";
import { planTopic } from "./topic";
import { SOURCE_IDS, SOURCE_NAMES, type RawFetcher } from "./types";

/*
 * The last-30-days stage as research.ts `research` runs it, beside the
 * planned tasks: the planner's topic (research.ts `parsePlan`) split by
 * topic.ts, the sources Settings › Research turned on searched by
 * pipeline.ts, and the result worded as findings by findings.ts. Without this
 * machine's web reader no source can be reached: the stage is then one
 * failed finding naming why, so the answer says what was not searched.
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
  now?: number;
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
}): Promise<{ findings: Finding[]; result: CommunityResult | null }> {
  const { settings } = opts.stage;
  const task = stageLabel(settings);
  if (!opts.reader && !opts.stage.fetchRaw) {
    return {
      findings: [{ task, text: "Not searched: this needs this machine's web reader, which is not installed.", failed: true }],
      result: null,
    };
  }
  const now = opts.stage.now ?? Date.now();
  const result = await researchCommunity({
    plan: planTopic(opts.plannedTopic, opts.question, settings.depth),
    settings,
    fetchRaw: opts.stage.fetchRaw ?? readerFetcher,
    webSearch: opts.reader?.search,
    now,
    signal: opts.signal,
  });
  return { findings: communityFindings(result, now), result };
}
