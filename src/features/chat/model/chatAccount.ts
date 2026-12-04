// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { accountHeadroom, bestFallbackAccount } from "../../providers/model/accountUsage";
import { classifyFailure, headroomOf, shouldTriggerFallback } from "../../providers/model/cliFallback";
import {
  providerAccounts,
  selectedProviderAccountId,
  supportsProviderAccounts,
} from "../../providers/model/providerAccounts";
import { rateLimitsForModel } from "../../providers/model/rateLimits";
import { getCachedRateLimits } from "../../providers/model/rateLimitsCache";
import type { HarnessId } from "../../sessions/model/session";

/**
 * Resolve the provider account id for a Chat or Research turn on `harness`.
 * Honors the user's home/global selection (`"~"` or provider default via
 * `selectedProviderAccountId(harness, undefined)`), and if that account's
 * cached rate limits show it is already at/near 100% exhaustion while a
 * sibling account is healthy, switches to the roomiest sibling account.
 */
export function resolveChatProviderAccountId(
  harness: HarnessId,
  model?: string,
  now = Date.now(),
): string | undefined {
  if (!supportsProviderAccounts(harness)) return undefined;
  let accountId = selectedProviderAccountId(harness, undefined);
  const left = headroomOf(harness, model, accountId, now);
  if (shouldTriggerFallback(left)) {
    const alt = nextChatFallbackAccountId(harness, [accountId], model, now);
    if (alt) accountId = alt;
  }
  return accountId;
}

/**
 * Pick the healthiest sibling account of `harness` not in `excludeAccountIds`.
 * Prefers an account with verified cached headroom (> 4%); if sibling limits are
 * not cached yet, picks the first non-exhausted, non-unavailable sibling.
 */
export function nextChatFallbackAccountId(
  harness: HarnessId,
  excludeAccountIds: string | Iterable<string> | undefined,
  model?: string,
  now = Date.now(),
): string | undefined {
  if (!supportsProviderAccounts(harness)) return undefined;
  const excluded = new Set<string>(
    typeof excludeAccountIds === "string"
      ? [excludeAccountIds]
      : excludeAccountIds
        ? [...excludeAccountIds]
        : [],
  );
  const others = providerAccounts(harness).filter((account) => !excluded.has(account.id));
  if (others.length === 0) return undefined;
  const best = bestFallbackAccount(
    others,
    (account) => rateLimitsForModel(getCachedRateLimits(harness, account.id), model),
    now,
    undefined,
    model,
  );
  if (best) return best.id;
  for (const account of others) {
    const raw = getCachedRateLimits(harness, account.id);
    if (raw.status === "unavailable") continue;
    const limits = model ? rateLimitsForModel(raw, model) : raw;
    const left = limits.billing === "apiKey" ? 100 : accountHeadroom(limits, now);
    if (left == null || !shouldTriggerFallback(left)) return account.id;
  }
  return undefined;
}

/** True when a Chat turn failure is an account/model quota or auth error worth retrying on a sibling account. */
export function shouldRetryChatOnSiblingAccount(harness: HarnessId, reason: unknown): boolean {
  if (!supportsProviderAccounts(harness)) return false;
  const text = reason instanceof Error ? reason.message : String(reason ?? "");
  const failure = classifyFailure(harness, text);
  return (
    failure != null &&
    (failure.reason === "usage_limit" ||
      failure.reason === "model_limit" ||
      failure.reason === "logged_out" ||
      failure.reason === "token_expired" ||
      failure.reason === "auth_failed")
  );
}
