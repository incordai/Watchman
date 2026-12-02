// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { HarnessEvent } from "../../../integrations/harness/core/types";
import type { TurnMetrics, TurnMetricsPart, TurnSavings } from "../../sessions/model/session";
import type { ResearchUsage } from "./research";
import { LOCAL_READER_NAME, type ReadTally } from "./webReader";

/*
 * What a Chat reply used, step by step: research planning, web reading and
 * the answer, each with the tokens its model calls reported (`turn.metrics`,
 * from the provider's text runner, e.g. claude/claudeText.ts). Kept on the
 * user's message (chatStore.ts `ChatMessage.usage`) and shown by the
 * transcript's turn footer, as a coding session's turn is (AgentTranscript.tsx
 * `TurnMetricsBadge`). Written by ChatPage.tsx; research.ts reports its own.
 */

/** What the AI actually received, thought, and used on one Chat turn (shown when the user slides open AI View). */
export type ChatAiTrace = {
  privacyProtected: boolean;
  tokensProtected: string[];
  /** Exact tokenized profile block sent to the AI model, if any. */
  sentProfile?: string;
  /** Preview of the outbound prompt text sent to the AI model after local tokenization. */
  sentPromptPreview?: string;
  /** Thinking / reasoning emitted by the model during this turn. */
  thinking?: string;
  /** Tool titles and steps executed during this turn. */
  toolsUsed?: string[];
};

export type ChatUsage = {
  /** Epoch ms when the reply was asked for. */
  startedAt: number;
  durationMs: number;
  parts: TurnMetricsPart[];
  /** What reading the web on this machine saved the reply (`readingSavings`). */
  saved?: TurnSavings;
  /** Hidden-by-default AI transparency trace (what AI saw, thinking, and tools used). */
  aiTrace?: ChatAiTrace;
};

/** Rough tokens in a text, as the providers count English prose. */
export const CHARS_PER_TOKEN = 4;

const tokensOf = (m: TurnMetrics) =>
  (m.inputTokens ?? 0) + (m.outputTokens ?? 0) + (m.cacheReadTokens ?? 0) + (m.cacheWriteTokens ?? 0);

/**
 * What the web reader saved one reply, from that reply's own measurements, no
 * price list: the pages' text the model did not have to read (all of each page
 * it opened, less the passages it was given), priced at the blended rate the
 * reply's answer was charged; and, for Research, each task's worker model call
 * it did not make, at what the planning call (same model) cost. Cached-token
 * rates pull the blended rate down, so the dollars are a floor, not a boast.
 */
export function readingSavings(opts: {
  read: ReadTally;
  /** The answer call's metrics: the rate saved tokens are priced at. */
  answer?: TurnMetrics;
  /** Worker model calls the reader did the work of, each priced at `perCall`. */
  calls?: number;
  perCall?: TurnMetrics;
}): TurnSavings | undefined {
  const pageTokens = Math.max(0, Math.round((opts.read.pageChars - opts.read.sentChars) / CHARS_PER_TOKEN));
  const calls = opts.calls ?? 0;
  const callTokens = calls && opts.perCall ? calls * tokensOf(opts.perCall) : 0;
  const tokens = pageTokens + callTokens;
  if (tokens <= 0) return undefined;
  const answerTokens = opts.answer ? tokensOf(opts.answer) : 0;
  const rate = opts.answer?.costUsd != null && answerTokens > 0 ? opts.answer.costUsd / answerTokens : undefined;
  const callUsd = calls && opts.perCall?.costUsd != null ? calls * opts.perCall.costUsd : undefined;
  const pageUsd = rate != null ? pageTokens * rate : undefined;
  const usd = pageUsd != null || callUsd != null ? (pageUsd ?? 0) + (callUsd ?? 0) : undefined;
  return usd != null ? { tokens, usd } : { tokens };
}

/** Several calls' metrics as one; undefined when none reported anything. */
export function sumMetrics(list: readonly (TurnMetrics | undefined)[]): TurnMetrics | undefined {
  const reported = list.filter((m): m is TurnMetrics => m !== undefined);
  if (!reported.length) return undefined;
  const add = (pick: (m: TurnMetrics) => number | undefined) => {
    const values = reported.map(pick).filter((v): v is number => v != null);
    return values.length ? values.reduce((a, b) => a + b, 0) : undefined;
  };
  const total: TurnMetrics = {
    inputTokens: add((m) => m.inputTokens),
    outputTokens: add((m) => m.outputTokens),
    cacheReadTokens: add((m) => m.cacheReadTokens),
    cacheWriteTokens: add((m) => m.cacheWriteTokens),
    costUsd: add((m) => m.costUsd),
  };
  const cacheable = (total.inputTokens ?? 0) + (total.cacheReadTokens ?? 0) + (total.cacheWriteTokens ?? 0);
  if ((total.cacheReadTokens != null || total.cacheWriteTokens != null) && cacheable > 0) {
    total.cacheHitPercent = ((total.cacheReadTokens ?? 0) / cacheable) * 100;
  }
  return Object.fromEntries(Object.entries(total).filter(([, v]) => v != null)) as TurnMetrics;
}

/** Collects what the model calls it is handed to report; `onEvent` goes to each call. */
export class MetricsMeter {
  private readonly seen: TurnMetrics[] = [];
  readonly onEvent = (event: HarnessEvent) => {
    if (event.type === "turn.metrics") this.seen.push(event);
  };
  get total(): TurnMetrics | undefined {
    return sumMetrics(this.seen);
  }
}

/** What the footer says for a step this machine did with no model. */
export const READER_NOTE = "0 tokens · read on this machine";

/** A model step's line: its metrics, or a note that the provider reported none. */
export function modelPart(label: string, metrics: TurnMetrics | undefined): TurnMetricsPart {
  return metrics ? { label, metrics } : { label, note: "not reported by the provider" };
}

/** A research run's steps (research.ts `ResearchUsage`), named by the worker model that ran them. */
export function researchParts(usage: ResearchUsage, worker: string): TurnMetricsPart[] {
  return [
    modelPart(`Planning the research · ${worker}`, usage.planning),
    usage.byReader
      ? { label: `Searching and reading the web · ${LOCAL_READER_NAME}`, note: READER_NOTE }
      : modelPart(`Searching and reading the web · ${worker}`, usage.reading),
  ];
}

/** The whole reply's metrics: every step added up. */
export function usageTotal(usage: ChatUsage): TurnMetrics | undefined {
  return sumMetrics(usage.parts.map((part) => part.metrics));
}
