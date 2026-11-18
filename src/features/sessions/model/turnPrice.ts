// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { watchman } from "../../../../src-tauri/memory-engine.json";
import type { TurnMetrics } from "./session";

/*
 * A TURN'S COST FROM THE PRICE TABLE (parity row 25, 2026-11-17). Claude reports what each turn cost; Codex and
 * agy report tokens only. Their cost is worked out here from `watchman.model_prices` in memory-engine.json (no
 * price is ever written in code), at the provider's API list price as Claude's is, and only for a model the table
 * prices: any other turn shows its tokens and no cost. Used by `integrations/harness/core/apply.ts`
 * mergeTurnMetrics for a turn whose provider reported no cost.
 */

/** One period of a model's prices, per 1,000,000 tokens in USD; `until` is its last day (UTC), absent from then on. */
export interface PricePeriod {
  until?: string;
  input: number;
  cached_input?: number;
  cache_write?: number;
  output: number;
}

/** One agent's prices: by model id, and whether its input tokens count its cache reads. */
export interface AgentPrices {
  input_counts_cache_reads: boolean;
  models: Record<string, PricePeriod[]>;
}

export type PriceTable = Record<string, AgentPrices>;

/** The shipped table (its `$comment` is not an agent). */
export const MODEL_PRICES: PriceTable = Object.fromEntries(
  Object.entries(watchman.model_prices).filter(([key]) => !key.startsWith("$")),
) as PriceTable;

const LEVEL = /-(?:minimal|low|medium|high|xhigh|max)$/;

/** A model as the table names it: no `<agent>:` prefix, no agy level suffix. */
const tableKey = (model: string) => model.trim().replace(/^[a-z]+:/, "").replace(LEVEL, "");

/** The prices of `model` for `agent` on the day of `at`, or undefined when the table has none. */
export function priceOf(table: PriceTable, agent: string, model: string, at: Date): (PricePeriod & { inputCountsCacheReads: boolean }) | undefined {
  const prices = table[agent];
  const key = tableKey(model);
  const periods = key ? prices?.models[key] : undefined;
  if (!prices || !periods) return undefined;
  const day = at.toISOString().slice(0, 10);
  const period = periods.find((p) => !p.until || day <= p.until);
  return period ? { ...period, inputCountsCacheReads: prices.input_counts_cache_reads } : undefined;
}

/**
 * What a turn's tokens cost for `agent` on `model`, or undefined when the table has no price for it or the turn
 * has no tokens. Cache reads at the cached price (taken out of the input first where the agent counts them in
 * it), cache writes at the write price where there is one, thinking paid as output.
 */
export function turnPriceUsd(
  table: PriceTable,
  agent: string,
  model: string,
  metrics: Pick<TurnMetrics, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "thinkingTokens">,
  at: Date,
): number | undefined {
  const price = priceOf(table, agent, model, at);
  const input = metrics.inputTokens ?? 0;
  const read = metrics.cacheReadTokens ?? 0;
  const write = metrics.cacheWriteTokens ?? 0;
  const output = (metrics.outputTokens ?? 0) + (metrics.thinkingTokens ?? 0);
  if (!price || input + read + write + output === 0) return undefined;
  const fresh = price.inputCountsCacheReads ? Math.max(0, input - read) : input;
  const perToken = (usdPerMillion: number) => usdPerMillion / 1_000_000;
  return (
    fresh * perToken(price.input) +
    read * perToken(price.cached_input ?? price.input) +
    write * perToken(price.cache_write ?? price.input) +
    output * perToken(price.output)
  );
}
