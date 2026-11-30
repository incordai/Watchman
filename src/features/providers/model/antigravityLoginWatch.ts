// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  notifyProviderAccountIdentitiesChanged,
  readProviderAccountIdentity,
  type ProviderAccountIdentity,
} from "./providerAccountIdentity";
import { loadRateLimits } from "./rateLimitsCache";

/** Poll interval for watching Antigravity terminal `/login` completion (pure local file read). */
export const ANTIGRAVITY_LOGIN_POLL_MS = 3_000;
/** Maximum polls before stopping (~5 minutes). */
export const ANTIGRAVITY_LOGIN_MAX_POLLS = 100;

const activeWatchers = new Map<string, () => void>();

function normalizeEmail(email: string | null | undefined): string | null {
  const trimmed = email?.trim().toLowerCase();
  return trimmed ? trimmed : null;
}

function identityArrived(
  baseline: ProviderAccountIdentity | null,
  baselineEmail: string | null,
  current: ProviderAccountIdentity | null,
): boolean {
  if (!current) return false;
  const currentEmail = normalizeEmail(current.email);
  if (currentEmail && currentEmail !== baselineEmail) return true;
  if (baseline === null) return true;
  return false;
}

/** Stop any active login watcher for `accountId`. */
export function stopAntigravityAccountLoginWatch(accountId: string): void {
  activeWatchers.get(accountId)?.();
}

/** Stop all active login watchers (for test cleanup). */
export function stopAllAntigravityLoginWatchesForTest(): void {
  for (const stop of [...activeWatchers.values()]) stop();
  activeWatchers.clear();
}

/**
 * Watch an Antigravity account profile after opening a sign-in terminal so
 * Watchman refreshes quota and account identity the moment `/login` writes its
 * credentials to disk, without waiting for the 10-minute heartbeat.
 *
 * Deduped per `accountId`: calling again replaces any previous watcher for
 * that account. Pure local file reads via `provider_account_identity` (no CLI
 * spawn) every 3 seconds, up to 100 polls (~5 minutes).
 */
export function watchAntigravityAccountLogin(accountId: string): () => void {
  stopAntigravityAccountLoginWatch(accountId);

  let cancelled = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight = false;
  let attempts = 0;

  const stop = () => {
    if (cancelled) return;
    cancelled = true;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    if (activeWatchers.get(accountId) === stop) {
      activeWatchers.delete(accountId);
    }
  };

  activeWatchers.set(accountId, stop);

  void (async () => {
    const baseline = await readProviderAccountIdentity("antigravity", accountId);
    if (cancelled) return;
    const baselineEmail = normalizeEmail(baseline?.email);

    timer = setInterval(() => {
      if (cancelled || inFlight) return;
      attempts += 1;
      inFlight = true;
      void readProviderAccountIdentity("antigravity", accountId)
        .then((current) => {
          if (cancelled) return;
          if (identityArrived(baseline, baselineEmail, current)) {
            stop();
            notifyProviderAccountIdentitiesChanged();
            void loadRateLimits("antigravity", accountId, true);
            return;
          }
          if (attempts >= ANTIGRAVITY_LOGIN_MAX_POLLS) {
            stop();
          }
        })
        .finally(() => {
          inFlight = false;
        });
    }, ANTIGRAVITY_LOGIN_POLL_MS);
  })();

  return stop;
}
