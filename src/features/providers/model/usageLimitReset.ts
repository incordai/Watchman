// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { HarnessId } from "../../sessions/model/session";
import { exhaustedWindowResetAt, rateLimitsForModel, type ProviderRateLimits } from "./rateLimits";
import { fetchAntigravityRateLimits, fetchClaudeRateLimits, fetchCodexRateLimits } from "./rateLimitsFetch";

/** Each provider's own window read, for an account. */
const LOOKUPS: Partial<Record<HarnessId, (accountId?: string) => Promise<ProviderRateLimits>>> = {
  claude: fetchClaudeRateLimits,
  codex: fetchCodexRateLimits,
  // agy has no accounts; its windows are per model group (`rateLimitsForModel`). Parity row 3, 2026-11-17.
  antigravity: () => fetchAntigravityRateLimits(),
};

/** Whether `harness`'s provider can be asked when its usage limit resets. */
export function canLookUpUsageReset(harness: HarnessId): boolean {
  return LOOKUPS[harness] != null;
}

/**
 * When a usage-limited session's spent window resets (epoch ms), asked of its provider when the stream
 * did not say: Claude and Codex on the session's account, Antigravity through `agy -p /quota` for the
 * session's model group. Null when the provider cannot be asked or no window is spent. Called by
 * `useUsageLimitResume.ts`.
 */
export async function usageLimitResetAt(session: {
  harness: HarnessId;
  providerAccountId?: string;
  model?: string;
}): Promise<number | null> {
  const lookup = LOOKUPS[session.harness];
  if (!lookup) return null;
  const limits = await lookup(session.providerAccountId);
  return exhaustedWindowResetAt(rateLimitsForModel(limits, session.model));
}
