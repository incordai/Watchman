// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Finding } from "../research";
import type { EngineResearch } from "./agentResearch";
import { communityFindings } from "./findings";
import { researchCommunity, type CommunityResult } from "./pipeline";
import type { ResearchSettings } from "./researchSettings";
import { planTopic } from "./topic";
import { SOURCE_IDS, SOURCE_NAMES, type SourceId } from "./types";

/*
 * The last-30-days stage as research.ts `research` runs it, beside the
 * planned tasks: the planner's topic (research.ts `parsePlan`) split by
 * topic.ts, the sources Settings › Research turned on searched by
 * pipeline.ts, and the result worded as findings by findings.ts.
 *
 * Every source is read by the memory engine (sources/engine.ts, `POST
 * /v1/memory/research`), with Watchman open or not: the web through its free
 * search or the paid one Settings › Research chose, X through the X
 * connector's access saved in the engine (`src-tauri/src/research_engine.rs`
 * keeps the keys and access there in step with Settings). A source the engine
 * cannot read is skipped and named.
 *
 * Siblings that also research: the planned tasks (webReader.ts `readTask`),
 * the model workers with web tools (research.ts `workerPrompt`), and the
 * memory engine's own headless agent (Inmem local_agent.rs,
 * WebSearch/WebFetch), which drafts for the engine's chat and proxy and
 * shares nothing with this stage but the saved findings it may read.
 */

export type CommunityStage = {
  settings: ResearchSettings;
  /** Replaces the engine call (tests give recorded answers). */
  engine?: EngineResearch;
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

/** The sources whose refusal the owner should hear at once: they read with something Settings › Research saved. */
function keyed(settings: ResearchSettings): SourceId[] {
  return [...(settings.webSearch === "builtin" ? [] : (["web"] as const)), "x"];
}

export async function runCommunityStage(opts: {
  stage: CommunityStage;
  question: string;
  plannedTopic: string | null;
  signal?: AbortSignal;
  /** Hears a paid web search's or X's refusal (bad key, no credits, log in again, rate limit), in the engine's words. */
  onNotice?: (message: string) => void;
}): Promise<{ findings: Finding[]; result: CommunityResult | null }> {
  const { settings } = opts.stage;
  const now = opts.stage.now ?? Date.now();
  const result = await researchCommunity({
    plan: planTopic(opts.plannedTopic, opts.question, settings.depth),
    settings,
    engine: opts.stage.engine,
    now,
    signal: opts.signal,
  });
  for (const source of keyed(settings)) {
    const outcome = result.outcomes.find((o) => o.source === source);
    if (outcome?.status === "skipped") opts.onNotice?.(outcome.reason);
  }
  // No source could be read at all (the engine down, or every source refused): one failed finding saying why,
  // never "nothing solid", which would be saved to memory as if the window had been searched.
  if (result.outcomes.length && result.outcomes.every((o) => o.status === "skipped")) {
    const why = [...new Set(result.outcomes.map((o) => (o.status === "skipped" ? o.reason : "")))].join("; ");
    return { findings: [{ task: stageLabel(settings), text: `Not searched: ${why}`, failed: true }], result };
  }
  return { findings: communityFindings(result, now), result };
}
