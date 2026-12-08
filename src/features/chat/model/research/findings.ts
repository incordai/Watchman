// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Finding } from "../research";
import type { CommunityResult } from "./pipeline";
import type { Scored } from "./scoring";
import { SOURCE_NAMES, type ResearchItem, type SourceOutcome } from "./types";
import { windowHeading, windowLabel, windowStart } from "./window";

/*
 * The last-30-days stage's result (pipeline.ts) as Research findings
 * (research.ts `Finding`): one per story, then one saying what was searched
 * and what was skipped; or a single "nothing solid" finding when the window
 * held no real evidence. research.ts hands them to `findingsBlock` for the
 * answering model and to researchMemory.ts `saveFinding` for memory, where
 * the engine's orchestration planner shows only a finding's opening (its
 * FINDING_TEXT_CHARS, 300): so each finding leads with the claim, then its
 * source address and date, and is whole on its own. Source-agnostic: an
 * item's counts arrive already worded by its adapter (`stats`).
 */

/** The claim line is cut here, so claim and source line fit the engine's 300-character view. */
const CLAIM_CHARS = 170;
const TASK_TITLE_CHARS = 70;
const ALSO_SHOWN = 3;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** "https://… (Reddit r/tauri, 2026-10-28, 155 upvotes, 97 comments)" */
export function citation(item: ResearchItem): string {
  const where = [SOURCE_NAMES[item.source], item.where].filter(Boolean).join(" ");
  const details = [where, item.date ? item.date.slice(0, 10) : "date unknown", item.stats].filter(Boolean).join(", ");
  return `${item.url} (${details})`;
}

/** One story as a finding: claim, source and date first; other sources and what enrichment read after. */
export function storyFinding(story: { lead: Scored; also: Scored[] }, days: number): Finding {
  const item = story.lead.item;
  const claim = clip(item.text ? `${item.title} — ${item.text}` : item.title, CLAIM_CHARS);
  const lines = [claim, `Source: ${citation(item)}`];
  for (const other of story.also.slice(0, ALSO_SHOWN)) lines.push(`Also: ${citation(other.item)}`);
  for (const extra of item.extras ?? []) {
    lines.push(extra.lines.length === 1 ? `${extra.label}: ${extra.lines[0]}` : `${extra.label}:\n${extra.lines.map((l) => `- ${l}`).join("\n")}`);
  }
  if (story.lead.grounded === false) lines.push("(Never names the subject: may be about something else.)");
  return {
    task: `${windowHeading(days)} · ${SOURCE_NAMES[item.source]}: ${clip(item.title, TASK_TITLE_CHARS)}`,
    text: lines.join("\n"),
  };
}

function skippedWords(outcomes: SourceOutcome[]): string {
  const skipped = outcomes.filter((o): o is Extract<SourceOutcome, { status: "skipped" }> => o.status === "skipped");
  return skipped.length ? ` Skipped: ${skipped.map((o) => `${SOURCE_NAMES[o.source]} (${o.reason})`).join("; ")}.` : "";
}

/** What was searched, over which dates, what came of it, and what was skipped and why. */
export function coverageText(result: CommunityResult, now: number): string {
  const searched = result.outcomes.flatMap((o) => (o.status === "ok" ? [`${SOURCE_NAMES[o.source]} (${o.items})`] : []));
  const from = new Date(windowStart(now, result.windowDays)).toISOString().slice(0, 10);
  const to = new Date(now).toISOString().slice(0, 10);
  const what = `"${result.plan.entity}"`;
  const head = searched.length
    ? `Searched ${searched.join(", ")} for ${what}, ${from} to ${to}: ${result.found} items, ${result.stories.length} kept.`
    : `No source could be searched for ${what}, ${from} to ${to}.`;
  const demoted = result.demoted ? ` ${result.demoted} demoted for never naming ${what}.` : "";
  const notes = result.notes.map((note) => ` ${note}.`).join("");
  return `${head}${demoted}${skippedWords(result.outcomes)}${notes}`;
}

/** The findings the stage adds to a research run. */
export function communityFindings(result: CommunityResult, now: number): Finding[] {
  const days = result.windowDays;
  const coverage = coverageText(result, now);
  if (result.solid === 0) {
    return [
      {
        task: `${windowHeading(days)} · nothing solid`,
        text: `Nothing solid in ${windowLabel(days)} about "${result.plan.entity}". ${coverage}`,
      },
    ];
  }
  const thin = result.solid === 1 ? " Only one solid item: treat it as thin evidence." : "";
  return [
    ...result.stories.map((story) => storyFinding(story, days)),
    { task: `${windowHeading(days)} · what was searched`, text: `${coverage}${thin}` },
  ];
}
