// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type {
  ProviderAccount,
  ProviderAccountProvider,
} from "./providerAccounts";

/** Identity the provider CLI cached on disk after sign-in. */
export type ProviderAccountIdentity = {
  email?: string | null;
  name?: string | null;
  plan?: string | null;
  organization?: string | null;
};

export async function readProviderAccountIdentity(
  provider: ProviderAccountProvider,
  accountId: string,
): Promise<ProviderAccountIdentity | null> {
  try {
    return await invoke<ProviderAccountIdentity | null>(
      "provider_account_identity",
      { provider, accountId },
    );
  } catch {
    return null;
  }
}

/** Org chip text: "Personal" for Claude's default "<name>'s Organization". */
export function identityOrganizationTag(
  identity: ProviderAccountIdentity | null | undefined,
): string | null {
  const name = identity?.organization?.trim();
  if (!name) return null;
  return /['’]s Organization$/.test(name) ? "Personal" : name;
}

const IDENTITY_CHANGE_EVENT = "watchman-provider-account-identities-changed";
const identityListeners = new Set<() => void>();

/** Notify every `useProviderAccountIdentities` subscriber to re-read cached CLI identities. */
export function notifyProviderAccountIdentitiesChanged(): void {
  for (const listener of identityListeners) listener();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(IDENTITY_CHANGE_EVENT));
  }
}

export function subscribeProviderAccountIdentities(
  listener: () => void,
): () => void {
  identityListeners.add(listener);
  return () => {
    identityListeners.delete(listener);
  };
}

export function identityKey(account: ProviderAccount): string {
  return `${account.provider}:${account.id}`;
}

/**
 * Load identities for `accounts`, keyed by `identityKey`. Re-reads whenever
 * `refreshKey` changes or `notifyProviderAccountIdentitiesChanged()` fires.
 */
export function useProviderAccountIdentities(
  accounts: ProviderAccount[],
  refreshKey?: unknown,
): Record<string, ProviderAccountIdentity | null> {
  const [identities, setIdentities] = useState<
    Record<string, ProviderAccountIdentity | null>
  >({});
  const [revision, setRevision] = useState(0);
  const key = accounts.map(identityKey).join("|");

  useEffect(
    () =>
      subscribeProviderAccountIdentities(() =>
        setRevision((value) => value + 1),
      ),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    void Promise.all(
      accounts.map(
        async (account) =>
          [
            identityKey(account),
            await readProviderAccountIdentity(account.provider, account.id),
          ] as const,
      ),
    ).then((entries) => {
      if (!cancelled) setIdentities(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refreshKey, revision]);

  return identities;
}
