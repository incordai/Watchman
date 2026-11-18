// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { nativeModelId } from "../../sessions/model/models";
import type { HarnessId } from "../../sessions/model/session";
import type { RateLimitProvider } from "./rateLimits";

/**
 * Incord Code's agent ids for the CLIs it drives (incord-code
 * `agent/registry.rs`), mapped to the usage each one spends. Any other id (an
 * API model, an agent the owner added) has no subscription window to show.
 */
const INCODE_AGENT_USAGE: Readonly<Record<string, RateLimitProvider>> = {
  "claude-code": "claude",
  codex: "codex",
  antigravity: "antigravity",
};

/**
 * Whose usage the footer shows for a session (`App.tsx` usageProviders →
 * `UsageFooter`): the CLI's own for its sessions, and for an Incord Code
 * session the CLI its picked agent runs on, which spends that same usage.
 */
export function usageProvidersFor(
  harness: HarnessId | undefined,
  model: string | undefined,
): RateLimitProvider[] {
  if (harness === "claude" || harness === "codex" || harness === "opencode" || harness === "antigravity") {
    return [harness];
  }
  if (harness === "incode" && model) {
    const provider = INCODE_AGENT_USAGE[nativeModelId(model)];
    return provider ? [provider] : [];
  }
  return [];
}

/**
 * The account whose usage is shown for `provider`: the session's own when it is
 * that CLI's session, the default for an Incord Code session (incode starts its
 * CLIs with no account folder, `incode.ts`, so they use the default sign-in),
 * else the account the project picked.
 */
export function usageAccountFor(
  provider: RateLimitProvider,
  session: { harness: HarnessId; providerAccountId?: string } | undefined,
  picked: string,
): string {
  if (session?.harness === provider && session.providerAccountId) return session.providerAccountId;
  if (session?.harness === "incode") return "default";
  return picked;
}
