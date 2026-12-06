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
let cacheRaw: string | null = null;
let revision = 0;
const listeners = new Set<() => void>();

function readMap(): SlotAccountMap {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    raw = null;
  }
  if (cache && raw === cacheRaw) return cache;
  cacheRaw = raw;
  if (!raw) {
    cache = {};
    return cache;
  }
  try {
    const parsed = JSON.parse(raw);
    cache = parsed && typeof parsed === "object" ? (parsed as SlotAccountMap) : {};
  } catch {
    cache = {};
  }
  return cache;
}

function writeMap(next: SlotAccountMap): void {
  const serialized = JSON.stringify(next);
  cache = next;
  cacheRaw = serialized;
  revision += 1;
  try {
    localStorage.setItem(STORAGE_KEY, serialized);
  } catch {
    // Ignore storage quota / private mode failures.
  }
  for (const listener of listeners) listener();
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== null && event.key !== STORAGE_KEY) return;
    cache = null;
    cacheRaw = null;
    revision += 1;
    for (const listener of listeners) listener();
  });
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

/** Canonical slot key for a confirmed orchestration run task (keyed by runId + task id or title). */
export function orchTaskAccountSlotKey(runId: string, taskKey: string): string {
  return `orch-task:${runId}:${taskKey.trim().toLowerCase()}`;
}

/** Remove every stored per-task account override belonging to `runId` when a run settles or is deleted. */
export function clearOrchRunAccountSlots(runId: string): void {
  const prefix = `orch-task:${runId}:`;
  const cur = readMap();
  let changed = false;
  const next: SlotAccountMap = {};
  for (const [k, v] of Object.entries(cur)) {
    if (k.startsWith(prefix)) {
      changed = true;
    } else {
      next[k] = v;
    }
  }
  if (changed) writeMap(next);
}

/** Canonical slot key for an Orchestrator role setting (Settings › Agents › Orchestrator). */
export function orchRoleAccountSlotKey(lead: string, role: string): string {
  return `orch-role:${lead}:${role}`;
}
