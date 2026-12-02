// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  providerAccountExists,
  selectedProviderAccountId,
  type ProviderAccountProvider,
} from "./providerAccounts";

const STORAGE_KEY = "watchman.slotProviderAccounts.v1";

type SlotAccountMap = Record<string, string>;

let cache: SlotAccountMap | null = null;
let revision = 0;
const listeners = new Set<() => void>();

function readMap(): SlotAccountMap {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      cache = {};
      return cache;
    }
    const parsed = JSON.parse(raw);
    cache = parsed && typeof parsed === "object" ? (parsed as SlotAccountMap) : {};
  } catch {
    cache = {};
  }
  return cache;
}

function writeMap(next: SlotAccountMap): void {
  cache = next;
  revision += 1;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / private mode failures.
  }
  for (const listener of listeners) listener();
}

function keyOf(slotKey: string, provider: ProviderAccountProvider): string {
  return `${slotKey}\0${provider}`;
}

export function subscribeSlotProviderAccounts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function slotProviderAccountsRevision(): number {
  return revision;
}

/**
 * Returns the explicit account pinned to `slotKey` for `provider` (e.g. Proxy, Auditor,
 * background job, orchestrator role, subagent, or proposal task), or falls back to the
 * project/global selected account when unset or deleted.
 */
export function slotProviderAccountId(
  slotKey: string,
  provider: ProviderAccountProvider,
  fallbackCwd?: string,
): string {
  const saved = readMap()[keyOf(slotKey, provider)];
  if (saved && providerAccountExists(provider, saved)) return saved;
  return selectedProviderAccountId(provider, fallbackCwd) || DEFAULT_PROVIDER_ACCOUNT_ID;
}

/** Returns only an explicitly saved slot override (if still valid), or undefined. */
export function explicitSlotProviderAccountId(
  slotKey: string,
  provider: ProviderAccountProvider,
): string | undefined {
  const saved = readMap()[keyOf(slotKey, provider)];
  return saved && providerAccountExists(provider, saved) ? saved : undefined;
}

export function setSlotProviderAccountId(
  slotKey: string,
  provider: ProviderAccountProvider,
  accountId: string,
): void {
  const next = { ...readMap(), [keyOf(slotKey, provider)]: accountId };
  writeMap(next);
}

/** Canonical slot key for a confirmed orchestration run task (keyed by runId + title). */
export function orchTaskAccountSlotKey(runId: string, taskTitle: string): string {
  return `orch-task:${runId}:${taskTitle.trim().toLowerCase()}`;
}
