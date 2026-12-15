// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * HARU BACKGROUND QUEUE PRE-WARMER & SILENT COMPUTER-USE PROMPT FILTER:
 * When the owner speaks or sends a follow-up message while Uma is busy or still speaking:
 * 1. For general chat messages, immediately starts Haru hybrid RAG (`queryAiKb`) and
 *    topic-indexed Uma memory (`buildProactiveUmaTopicContext`) in the background so the
 *    moment the queued turn starts, context is already warm (0ms extra wait).
 * 2. For Computer-Use commands, skips irrelevant life-coaching KB lookups and strips the
 *    mandatory DNA curiosity question block so Uma strictly executes the task with zero
 *    interruptions or unsolicited suggestions.
 */

import { queryAiKb, type AiKbQueryResponse, type DnaResult } from "../../dna/model/dnaEngine";
import { isComputerUseRequest } from "./incuClient";
import { buildProactiveUmaTopicContext } from "./umaLearning";

const PREWARM_TTL_MS = 35_000;

interface PrewarmEntry {
  atMs: number;
  computerUse: boolean;
  kbPromise: Promise<DnaResult<AiKbQueryResponse> | null> | null;
  topicPromise: Promise<string> | null;
}

const prewarmCache = new Map<string, PrewarmEntry>();

function cacheKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ");
}

function pruneExpired(now = Date.now()): void {
  for (const [k, entry] of prewarmCache) {
    if (now - entry.atMs > PREWARM_TTL_MS) prewarmCache.delete(k);
  }
  while (prewarmCache.size > 16) {
    const oldest = prewarmCache.keys().next().value;
    if (oldest === undefined) break;
    prewarmCache.delete(oldest);
  }
}

/**
 * Kick off Haru + topic-memory pre-warming in the background for a queued user message
 * while the current turn or voice playback is still running.
 */
export function prewarmQueuedTurn(raw: string): void {
  const clean = raw.trim();
  if (clean.length < 2) return;
  const key = cacheKey(clean);
  pruneExpired();
  if (prewarmCache.has(key)) return;

  const computerUse = isComputerUseRequest(clean);
  const entry: PrewarmEntry = {
    atMs: Date.now(),
    computerUse,
    kbPromise: computerUse
      ? null
      : queryAiKb(clean, {
          top_k: 5,
          use_haru: true,
          live_chat: true,
        }).catch(() => null),
    topicPromise: buildProactiveUmaTopicContext(clean).catch(() => ""),
  };
  prewarmCache.set(key, entry);
}

/** Consume any in-flight or completed Haru KB pre-warm for `raw` (returns null if none). */
export function consumePrewarmedKb(raw: string): Promise<DnaResult<AiKbQueryResponse> | null> | null {
  const key = cacheKey(raw);
  const entry = prewarmCache.get(key);
  if (!entry || Date.now() - entry.atMs > PREWARM_TTL_MS) return null;
  const p = entry.kbPromise;
  entry.kbPromise = null;
  if (!entry.topicPromise) prewarmCache.delete(key);
  return p;
}

/** Consume any in-flight or completed Uma topic-memory pre-warm for `raw` (returns null if none). */
export function consumePrewarmedUmaTopic(raw: string): Promise<string> | null {
  const key = cacheKey(raw);
  const entry = prewarmCache.get(key);
  if (!entry || Date.now() - entry.atMs > PREWARM_TTL_MS) return null;
  const p = entry.topicPromise;
  entry.topicPromise = null;
  if (!entry.kbPromise) prewarmCache.delete(key);
  return p;
}

/** Reset prewarm cache (for tests). */
export function clearPrewarmCacheForTests(): void {
  prewarmCache.clear();
}

/**
 * Strip the mandatory DNA curiosity question & unsolicited-suggestion blocks from system
 * instructions during Computer-Use execution so Uma follows ONLY the desktop task cleanly.
 */
export function stripDnaCuriosityForComputerUse(instructions?: string): string {
  if (!instructions) return "";
  return instructions
    .replace(
      /Organic DNA curiosity cues[\s\S]*?(?=\n\n(?:Owner's|Background|Behavioral|Available|Connected|Live|Recent|KEEP THE CONVERSATION|Topic-matched|Indexed DNA)|$)/gi,
      "",
    )
    .replace(
      /KEEP THE CONVERSATION ALIVE, BUILD DNA[\s\S]*?(?=\n\n(?:Available|Connected|Live|Topic-matched|Indexed DNA)|$)/gi,
      "",
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const COMPUTER_USE_QUIET_MODE_RULE = [
  "COMPUTER-USE EXECUTION MODE (STRICT):",
  "- Follow ONLY the user's exact desktop/browser task. Execute chained steps cleanly in order.",
  "- Do NOT ask any DNA, personal curiosity, or 'by the way' follow-up questions.",
  "- Do NOT add unsolicited suggestions, tips, or life-coaching chatter.",
  "- Confirm completion in ONE crisp sentence (<= 10 words, e.g. 'Opened YouTube in Chrome.' or 'Searching YouTube for Inception in Chrome.').",
].join("\n");
