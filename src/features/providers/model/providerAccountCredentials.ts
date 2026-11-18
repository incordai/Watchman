// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import {
  isApiKeyAccount,
  type ProviderAccount,
  type ProviderAccountProvider,
} from "./providerAccounts";

/** Remove a named profile's native credentials before its UI metadata. */
export async function removeProviderAccountCredentials(
  provider: ProviderAccountProvider,
  accountId: string,
): Promise<void> {
  await invoke("provider_account_remove", { provider, accountId });
}

/**
 * Sign a named account in with an API key. Claude's key goes to the OS
 * credential store and is handed to that account's Claude when it starts;
 * Codex keeps its own through `codex login --with-api-key` in the account's
 * profile. Either way the key is never stored or read back by the UI.
 */
export async function signInProviderAccountWithApiKey(
  provider: ProviderAccountProvider,
  accountId: string,
  key: string,
): Promise<void> {
  if (provider === "codex") {
    await invoke("provider_account_codex_api_login", { accountId, key });
    return;
  }
  await invoke("provider_account_key_set", { provider, accountId, key });
}

/** Whether a Claude API-key account still has its key saved. Never the key. */
export function providerAccountKeyIsSet(accountId: string): Promise<boolean> {
  return invoke<boolean>("provider_account_key_status", {
    provider: "claude",
    accountId,
  });
}

/**
 * Claude API-key account ids whose saved key is gone (e.g. removed from the
 * system keychain by hand). Codex keeps its key in the profile, so it is not
 * checked here. `version` reloads after accounts change.
 */
export function useMissingProviderAccountKeys(
  accounts: ProviderAccount[],
  version: unknown,
): ReadonlySet<string> {
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const ids = accounts
    .filter(
      (account) => account.provider === "claude" && isApiKeyAccount(account),
    )
    .map((account) => account.id)
    .join("|");

  useEffect(() => {
    let cancelled = false;
    const targets = ids ? ids.split("|") : [];
    void Promise.all(
      targets.map(async (id) => {
        try {
          return (await providerAccountKeyIsSet(id)) ? null : id;
        } catch {
          // An unreadable store is not proof the key is gone.
          return null;
        }
      }),
    ).then((results) => {
      if (cancelled) return;
      setMissing(new Set(results.filter((id) => id != null)));
    });
    return () => {
      cancelled = true;
    };
  }, [ids, version]);

  return missing;
}
