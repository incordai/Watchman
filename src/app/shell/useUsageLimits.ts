// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { consumeCodexRateLimitResetCredit } from "../../features/providers/model/rateLimitsFetch";
import {
  errorRateLimits,
  unavailableRateLimits,
  type RateLimitProvider,
} from "../../features/providers/model/rateLimits";
import {
  getCachedRateLimits,
  loadRateLimits,
  setCachedRateLimits,
  useCachedRateLimits,
} from "../../features/providers/model/rateLimitsCache";
import { HARNESS_TITLE } from "../../features/sessions/model/session";
import { loginHarness } from "../../integrations/harness/core/auth";
import {
  getHarnessAvailabilitySnapshot,
  isHarnessAvailable,
  subscribeHarnessAvailability,
} from "../../integrations/harness/core/availabilityState";
import { watchAntigravityAccountLogin } from "../../features/providers/model/antigravityLoginWatch";
import { notifyProviderAccountIdentitiesChanged } from "../../features/providers/model/providerAccountIdentity";
import {
  newProviderAccount,
  providerAccountExists,
  providerAccounts,
  saveProviderAccount,
  selectProviderAccount,
  selectedProviderAccountId,
  subscribeProviderAccounts,
  type ProviderAccountProvider,
} from "../../features/providers/model/providerAccounts";
import { registerAccountFolder } from "../../features/providers/model/accountFolders";
import { usageAccountFor } from "../../features/providers/model/usageProviders";
import { requestAgentTerminal } from "../../features/terminal/model/openAgentTerminal";
import type { UsageFooterSession } from "./UsageFooter";

/*
 * The usage footer's state (`UsageFooter.tsx`): which account each provider's
 * usage is read for, loading and refreshing it, Codex's reset credit, signing
 * in again, and adding or picking an account. Reads and writes the shared
 * snapshot in `rateLimitsCache.ts`; accounts live in `providerAccounts.ts`.
 */

const REMOVED_ACCOUNT = "This conversation uses a removed account";

/** How often the footer reads every shown usage again by itself (the owner, 2026-11-27: every 10 minutes). */
export const USAGE_AUTO_REFRESH_MS = 10 * 60_000;

/** One account-scoped provider's usage, for the session's or the project's account. */
export function useProviderUsage(
  provider: ProviderAccountProvider,
  session: UsageFooterSession | undefined,
  project: string | undefined,
) {
  const accountId = usageAccountFor(provider, session, selectedProviderAccountId(provider, project));
  const available = providerAccountExists(provider, accountId);
  const cached = useCachedRateLimits(provider, accountId);
  return {
    accountId,
    accounts: providerAccounts(provider),
    available,
    limits: available ? cached : unavailableRateLimits(provider, REMOVED_ACCOUNT),
  };
}

/** Re-render when an account is added, removed or picked anywhere. */
export function useAccountsVersion(): void {
  const [, setVersion] = useState(0);
  useEffect(() => subscribeProviderAccounts(() => setVersion((value) => value + 1)), []);
}

export type UsageTarget = { provider: RateLimitProvider; accountId: string };

export type UsageProviderSelection = {
  accountId: string;
  available: boolean;
  accounts?: readonly { id: string }[];
};

/**
 * The provider accounts the footer reads usage for. For active multi-account
 * providers (`claude`, `codex`, `antigravity`), includes the active account
 * first plus every other configured account so the shared usage cache stays
 * warm for instant A → B → C fallback when the active account nears 95-98%.
 */
export function usageTargets(
  want: Record<RateLimitProvider, boolean>,
  claude: UsageProviderSelection,
  codex: UsageProviderSelection,
  antigravity: UsageProviderSelection = {
    accountId: "default",
    available: true,
  },
): UsageTarget[] {
  const targets: UsageTarget[] = [];
  const addProvider = (
    provider: ProviderAccountProvider,
    wanted: boolean,
    selection: UsageProviderSelection,
  ) => {
    if (!wanted) return;
    const seen = new Set<string>();
    if (selection.available) {
      targets.push({ provider, accountId: selection.accountId });
      seen.add(selection.accountId);
    }
    for (const account of selection.accounts ?? []) {
      if (seen.has(account.id)) continue;
      seen.add(account.id);
      targets.push({ provider, accountId: account.id });
    }
  };
  addProvider("claude", want.claude, claude);
  addProvider("codex", want.codex, codex);
  if (want.opencode) targets.push({ provider: "opencode", accountId: "default" });
  addProvider("antigravity", want.antigravity, antigravity);
  return targets;
}

/** Record a failed action on the provider's cached usage, so its chip says why. */
function recordFailure(provider: RateLimitProvider, accountId: string, error: unknown, fallback: string): void {
  const message = error instanceof Error ? error.message : fallback;
  setCachedRateLimits(
    provider,
    accountId,
    errorRateLimits(provider, message, getCachedRateLimits(provider, accountId)),
  );
}

/** Sign in again and prove it with a fresh usage read. */
async function signInAndVerify(provider: RateLimitProvider, accountId: string): Promise<void> {
  await (accountId === "default" ? loginHarness(provider) : loginHarness(provider, accountId));
  const value = await loadRateLimits(provider, accountId, true);
  if (value.status !== "ok") {
    throw new Error(value.error || `${HARNESS_TITLE[provider]} sign-in could not be verified`);
  }
}

/**
 * The footer's provider jobs, one at a time: a refresh joins one already
 * running; a reset or a sign-in waits for it, then runs. `refreshing` is true
 * while any of them runs. A failed reset or sign-in is recorded on its
 * provider's usage and rethrown to the chip that asked.
 */
export function useUsageJobs(targets: UsageTarget[]) {
  const [refreshing, setRefreshing] = useState(false);
  const inflight = useRef<Promise<void> | null>(null);

  // New accounts load once. Returning from Settings or focusing the window
  // reads the shared snapshot without starting another provider request.
  useEffect(() => {
    for (const target of targets) void loadRateLimits(target.provider, target.accountId);
  }, [targets]);

  const settle = useCallback(() => {
    inflight.current = null;
    setRefreshing(false);
  }, []);

  const refresh = useCallback(() => {
    if (inflight.current) return inflight.current;
    setRefreshing(true);
    notifyProviderAccountIdentitiesChanged();
    const run = Promise.allSettled(targets.map((t) => loadRateLimits(t.provider, t.accountId, true)))
      .then(() => undefined)
      .finally(settle);
    inflight.current = run;
    return run;
  }, [settle, targets]);

  // Read again by itself every few minutes (the owner, 2026-11-27: the meter never moved until refreshed by hand).
  useEffect(() => {
    if (targets.length === 0) return undefined;
    const timer = setInterval(() => void refresh(), USAGE_AUTO_REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh, targets.length]);

  const exclusive = useCallback(
    async <T>(provider: RateLimitProvider, accountId: string, fallback: string, op: () => Promise<T>): Promise<T> => {
      while (inflight.current) await inflight.current;
      setRefreshing(true);
      const operation = op().catch((error: unknown) => {
        recordFailure(provider, accountId, error, fallback);
        throw error;
      });
      const tracked = operation.finally(settle);
      inflight.current = tracked.then(
        () => undefined,
        () => undefined,
      );
      return tracked;
    },
    [settle],
  );

  return { refreshing, refresh, exclusive };
}

/** Spend a Codex reset credit, then read the account's usage again. */
export function useCodexReset(
  exclusive: ReturnType<typeof useUsageJobs>["exclusive"],
  codexAccountId: string,
) {
  return useCallback(
    (creditId?: string) =>
      exclusive("codex", codexAccountId, "Could not use Codex reset", async () => {
        const outcome = await consumeCodexRateLimitResetCredit(creditId, codexAccountId);
        await loadRateLimits("codex", codexAccountId, true);
        return outcome;
      }),
    [codexAccountId, exclusive],
  );
}

/** Sign one provider account in again, verified by a fresh usage read. */
export function useReconnect(
  exclusive: ReturnType<typeof useUsageJobs>["exclusive"],
  provider: RateLimitProvider,
  accountId: string,
) {
  return useCallback(
    () => exclusive(provider, accountId, "Could not complete sign-in", () => signInAndVerify(provider, accountId)),
    [accountId, exclusive, provider],
  );
}

/** Pick an account for the project, or add one: signed in, saved, given Incord, then picked. */
export function useAccountActions(
  project: string | undefined,
  onSelectAccount?: (provider: ProviderAccountProvider, accountId: string) => void,
) {
  const selectAccount = useCallback(
    (provider: ProviderAccountProvider, accountId: string) => {
      selectProviderAccount(provider, project, accountId);
      onSelectAccount?.(provider, accountId);
    },
    [onSelectAccount, project],
  );
  const addAccount = useCallback(
    async (provider: ProviderAccountProvider, label: string) => {
      const account = newProviderAccount(provider, label);
      if (provider === "antigravity") {
        saveProviderAccount(account);
        void registerAccountFolder(account);
        selectAccount(provider, account.id);
        requestAgentTerminal({
          id: "antigravity",
          label: `Antigravity (${account.label})`,
          accountId: account.id,
        });
        watchAntigravityAccountLogin(account.id);
        return account;
      }
      await loginHarness(provider, account.id);
      saveProviderAccount(account);
      // Incord into the account's own folder, before its first session.
      void registerAccountFolder(account);
      selectAccount(provider, account.id);
      return account;
    },
    [selectAccount],
  );
  return { selectAccount, addAccount };
}

/**
 * Memoised `usageTargets`, stable while what it reads is unchanged.
 * Always includes every shown footer provider PLUS every configured account of
 * every installed multi-account provider (`claude`, `codex`, `antigravity`), so
 * the 10-minute heartbeat keeps every account's cache warm even when another
 * provider is active in the footer.
 */
export function useUsageTargets(
  providers: RateLimitProvider[],
  claude: UsageProviderSelection,
  codex: UsageProviderSelection,
  antigravity: UsageProviderSelection = {
    accountId: "default",
    available: true,
  },
): UsageTarget[] {
  const availabilityVersion = useSyncExternalStore(
    subscribeHarnessAvailability,
    getHarnessAvailabilitySnapshot,
    getHarnessAvailabilitySnapshot,
  );
  const wantClaude = providers.includes("claude") || isHarnessAvailable("claude");
  const wantCodex = providers.includes("codex") || isHarnessAvailable("codex");
  const wantOpencode = providers.includes("opencode");
  const wantAntigravity =
    providers.includes("antigravity") || isHarnessAvailable("antigravity");
  const { accountId: claudeId, available: claudeOk } = claude;
  const { accountId: codexId, available: codexOk } = codex;
  const { accountId: agyId, available: agyOk } = antigravity;
  const claudeAccounts = claude.accounts ?? providerAccounts("claude");
  const codexAccounts = codex.accounts ?? providerAccounts("codex");
  const agyAccounts = antigravity.accounts ?? providerAccounts("antigravity");
  const claudeIds = claudeAccounts.map((a) => a.id).join("\0");
  const codexIds = codexAccounts.map((a) => a.id).join("\0");
  const agyIds = agyAccounts.map((a) => a.id).join("\0");
  return useMemo(
    () =>
      usageTargets(
        {
          claude: wantClaude,
          codex: wantCodex,
          opencode: wantOpencode,
          antigravity: wantAntigravity,
        },
        {
          accountId: claudeId,
          available: claudeOk,
          accounts: claudeIds ? claudeIds.split("\0").map((id) => ({ id })) : undefined,
        },
        {
          accountId: codexId,
          available: codexOk,
          accounts: codexIds ? codexIds.split("\0").map((id) => ({ id })) : undefined,
        },
        {
          accountId: agyId,
          available: agyOk,
          accounts: agyIds ? agyIds.split("\0").map((id) => ({ id })) : undefined,
        },
      ),
    [
      availabilityVersion,
      agyId,
      agyIds,
      agyOk,
      claudeId,
      claudeIds,
      claudeOk,
      codexId,
      codexIds,
      codexOk,
      wantAntigravity,
      wantClaude,
      wantCodex,
      wantOpencode,
    ],
  );
}
