// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  providerAccounts,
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
 * All slots (Subagents, BTW, Research, Proxy, Auditor, Orchestrator, Background jobs)
 * inherit the active provider account selected on the main station — if main is on
 * account XYZ or falls back to account #2, every slot follows the exact same account.
 */
export function slotProviderAccountId(
  _slotKey: string,
  provider: ProviderAccountProvider,
  fallbackCwd?: string,
): string {
  return selectedProviderAccountId(provider, fallbackCwd) || DEFAULT_PROVIDER_ACCOUNT_ID;
}

/**
 * Returns an explicit per-slot account override (used by Orchestrator tasks and
 * Orchestrator role settings so each worker or role can target a specific
 * multi-account profile, e.g. a second Antigravity/Codex/Claude account).
 * Returns `undefined` if no override is stored or the saved account was removed.
 */
export function explicitSlotProviderAccountId(
  slotKey: string,
  provider: ProviderAccountProvider,
): string | undefined {
  const saved = readMap()[keyOf(slotKey, provider)];
  if (!saved) return undefined;
  return providerAccounts(provider).some((account) => account.id === saved)
    ? saved
    : undefined;
}

export function setSlotProviderAccountId(
  slotKey: string,
  provider: ProviderAccountProvider,
  accountId: string,
): void {
  const next = { ...readMap(), [keyOf(slotKey, provider)]: accountId };
  writeMap(next);
}

export function clearSlotProviderAccountId(
  slotKey: string,
  provider: ProviderAccountProvider,
): void {
  const cur = readMap();
  const key = keyOf(slotKey, provider);
  if (!(key in cur)) return;
  const { [key]: _removed, ...rest } = cur;
  writeMap(rest);
}

/** Canonical slot key for a confirmed orchestration run task (keyed by runId + title). */
export function orchTaskAccountSlotKey(runId: string, taskTitle: string): string {
  return `orch-task:${runId}:${taskTitle.trim().toLowerCase()}`;
}

/** Canonical slot key for an Orchestrator role setting (Settings › Agents › Orchestrator). */
export function orchRoleAccountSlotKey(lead: string, role: string): string {
  return `orch-role:${lead}:${role}`;
}
