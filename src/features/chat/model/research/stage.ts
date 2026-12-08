// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Finding } from "../research";
import { fetchResearchContext, type EngineResearch, type ResearchContextAnswer } from "./agentResearch";
import { communityFindings } from "./findings";
import { researchCommunity, type CommunityResult } from "./pipeline";
import type { ResearchSettings } from "./researchSettings";
import { planTopic } from "./topic";
import { SOURCE_IDS, SOURCE_NAMES, type SourceId } from "./types";
import { windowHeading, windowToken } from "./window";

/** All embedded Inveda live-data vertical sources. */
export const INVEDA_SOURCES: readonly SourceId[] = ["news", "markets", "crypto", "edgar", "docs"];

/**
 * Resolve effective sources for a Research run:
 * - Deep Research (`depth === "deep"`): combines ALL embedded Inveda sources (`news`, `markets`,
 *   `crypto`, `edgar`, `docs`) with all standard Research sources (`web`, `reddit`, `hackernews`,
 *   `youtube`, `polymarket`, `github`, plus `x` if enabled).
 * - Normal / Quick Research: preserves the configured sources while running Inveda one-call
 *   context FIRST (see `runCommunityStage`).
 */
export function effectiveStageSettings(settings: ResearchSettings): ResearchSettings {
  if (settings.depth !== "deep") return settings;
  const merged = { ...settings.sources };
  for (const id of INVEDA_SOURCES) {
    merged[id] = true;
  }
  return { ...settings, sources: merged };
}

/** Format an embedded Inveda one-call context bundle into a top-priority Research finding. */
export function formatInvedaContextFinding(answer: ResearchContextAnswer, question: string): Finding | null {
  if (!answer.ok || !Array.isArray(answer.rows) || answer.rows.length === 0) return null;
  const lines = answer.rows.slice(0, 10).map((r) => {
    const src = r.source ? `[${r.source}] ` : "";
    const dt = r.date ? ` (${r.date})` : "";
    const url = r.url ? ` — ${r.url}` : "";
    const sum = (r.summary || r.text || "").replace(/\s+/g, " ").trim().slice(0, 260);
    return `- ${src}${r.title || "Result"}${dt}${url}${sum ? `\n  ${sum}` : ""}`;
  });
  const sourcesTag = answer.sources_used?.length ? answer.sources_used.join(", ") : answer.category || "inveda";
  return {
    task: `Inveda live context (${answer.category || "auto"} · ${answer.window || "24h"} · ${sourcesTag})`,
    text: `Live embedded Inveda + Inbrowse findings for "${question.slice(0, 140)}" (fetched locally, zero paid search tokens):\n${lines.join("\n")}`,
  };
}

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
 * Normal research runs embedded Inveda one-call context FIRST (`POST
 * /v1/memory/research/context`, with automatic local Inbrowse fallback); Deep
 * research enables ALL Inveda verticals + ALL Research sources combined.
 */

export type CommunityStage = {
  settings: ResearchSettings;
  /** Replaces the engine call (tests give recorded answers). */
  engine?: EngineResearch;
  /** Optional injectable Inveda one-call context fetcher (defaults to live HTTP `fetchResearchContext`). */
  invedaContext?: typeof fetchResearchContext;
  now?: number;
};

/** What the status line names while the stage runs. */
export function stageLabel(settings: ResearchSettings): string {
  const effective = effectiveStageSettings(settings);
  const names = SOURCE_IDS.filter((id) => effective.sources[id]).map((id) => SOURCE_NAMES[id]);
  return `${windowHeading(effective.windowDays)} on ${names.join(", ")}`;
}

/** Whether any source is on: with none, the stage does not run at all. */
export function stageWanted(stage: CommunityStage | undefined): stage is CommunityStage {
  if (!stage) return false;
  const effective = effectiveStageSettings(stage.settings);
  return SOURCE_IDS.some((id) => effective.sources[id]);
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
  const settings = effectiveStageSettings(opts.stage.settings);
  const now = opts.stage.now ?? Date.now();
  const plan = planTopic(opts.plannedTopic, opts.question, settings.depth);

  // Run embedded Inveda one-call context FIRST (with local Inbrowse fallback inside inmem)
  // whenever running live (or when a test explicitly injects `invedaContext`).
  const invedaFn = opts.stage.invedaContext ?? (!opts.stage.engine ? fetchResearchContext : undefined);
  const invedaPromise: Promise<Finding | null> = invedaFn
    ? invedaFn(
        {
          category: "auto",
          query: opts.question.trim().slice(0, 220),
          window: windowToken(settings.windowDays),
          limit: settings.depth === "deep" ? 6 : 4,
          budget_ms: settings.depth === "deep" ? 10_000 : 6_000,
        },
        opts.signal,
      )
        .then((answer) => formatInvedaContextFinding(answer, opts.question))
        .catch(() => null)
    : Promise.resolve(null);

  const [invedaFinding, result] = await Promise.all([
    invedaPromise,
    researchCommunity({
      plan,
      settings,
      engine: opts.stage.engine,
      now,
      signal: opts.signal,
    }),
  ]);

  for (const source of keyed(settings)) {
    const outcome = result.outcomes.find((o) => o.source === source);
    if (outcome?.status === "skipped") opts.onNotice?.(outcome.reason);
  }
  // No source could be read at all (the engine down, or every source refused):
  // if Inveda still returned live data, return it; otherwise report the failure clearly.
  if (result.outcomes.length && result.outcomes.every((o) => o.status === "skipped")) {
    if (invedaFinding) {
      return { findings: [invedaFinding], result };
    }
    const why = [...new Set(result.outcomes.map((o) => (o.status === "skipped" ? o.reason : "")))].join("; ");
    return { findings: [{ task: stageLabel(settings), text: `Not searched: ${why}`, failed: true }], result };
  }
  const community = communityFindings(result, now);
  return {
    findings: invedaFinding ? [invedaFinding, ...community] : community,
    result,
  };
}
