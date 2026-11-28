// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";

export interface IncodeTokenLimits {
  /** Reply token ceiling (`0` = Unlimited). */
  maxTokens: number;
  /** Sub-agent reply token ceiling (`0` = Unlimited). */
  subMaxTokens: number;
  /** Context window before auto-compaction (`0` = Unlimited / never auto-compact). */
  contextWindow: number;
  /** Tool rounds allowed per turn (`0` = Unlimited). */
  maxSteps: number;
  /** Recent turns whose tool/code-read outputs stay unfolded (`0` = Unlimited / keep all). */
  keepToolTurns: number;
  /** CLI session context fold percentage (`0` = Unlimited / never fold). */
  cliFoldAtPercent: number;
}

export const DEFAULT_INCODE_TOKEN_LIMITS: IncodeTokenLimits = {
  maxTokens: 50_000,
  subMaxTokens: 50_000,
  contextWindow: 200_000,
  maxSteps: 80,
  keepToolTurns: 3,
  cliFoldAtPercent: 75,
};

/** Discrete slider stops starting at 30K → 50K → 100K → Unlimited (`0`). */
export const REPLY_TOKEN_STOPS = [30_000, 50_000, 100_000, 0] as const;

/** Context window stops: 128K → 200K → 500K → 1M → Unlimited (`0`). */
export const CONTEXT_WINDOW_STOPS = [128_000, 200_000, 500_000, 1_000_000, 0] as const;

/** Tool rounds per turn stops: 40 → 80 → 150 → 300 → Unlimited (`0`). */
export const MAX_STEPS_STOPS = [40, 80, 150, 300, 0] as const;

/** Unfolded tool-output turn stops: 1 → 3 → 5 → 10 → Unlimited (`0`). */
export const KEEP_TOOL_TURNS_STOPS = [1, 3, 5, 10, 0] as const;

/** CLI context fold threshold stops: 60% → 75% → 85% → 95% → Unlimited (`0`). */
export const CLI_FOLD_PERCENT_STOPS = [60, 75, 85, 95, 0] as const;

const STORAGE_KEY = "watchman.incodeTokenLimits.v1";
const listeners = new Set<() => void>();
let cachedRaw: string | null = null;
let cachedValue: IncodeTokenLimits = DEFAULT_INCODE_TOKEN_LIMITS;

function emit(): void {
  for (const fn of listeners) fn();
}

export function stopIndexFor(stops: readonly number[], value: number): number {
  if (value === 0) {
    const unlimitedIdx = stops.indexOf(0);
    return unlimitedIdx >= 0 ? unlimitedIdx : stops.length - 1;
  }
  const exact = stops.indexOf(value);
  if (exact >= 0) return exact;
  let bestIdx = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < stops.length; i += 1) {
    const candidate = stops[i]!;
    if (candidate === 0) continue;
    const dist = Math.abs(candidate - value);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function formatTokenStop(value: number): string {
  if (value === 0) return "Unlimited";
  if (value >= 1_000_000) return `${Math.round(value / 1_000_000)}M`;
  return `${Math.round(value / 1_000)}K`;
}

export function formatStepsStop(value: number): string {
  return value === 0 ? "Unlimited" : `${value} steps`;
}

export function formatKeepTurnsStop(value: number): string {
  if (value === 0) return "Unlimited";
  return value === 1 ? "1 turn" : `${value} turns`;
}

export function formatCliFoldStop(value: number): string {
  return value === 0 ? "Unlimited" : `${value}%`;
}

function normalizeLimits(raw: Partial<IncodeTokenLimits> | null | undefined): IncodeTokenLimits {
  if (!raw || typeof raw !== "object") return DEFAULT_INCODE_TOKEN_LIMITS;
  const num = (v: unknown, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;
  return {
    maxTokens: num(raw.maxTokens, DEFAULT_INCODE_TOKEN_LIMITS.maxTokens),
    subMaxTokens: num(raw.subMaxTokens, DEFAULT_INCODE_TOKEN_LIMITS.subMaxTokens),
    contextWindow: num(raw.contextWindow, DEFAULT_INCODE_TOKEN_LIMITS.contextWindow),
    maxSteps: num(raw.maxSteps, DEFAULT_INCODE_TOKEN_LIMITS.maxSteps),
    keepToolTurns: num(raw.keepToolTurns, DEFAULT_INCODE_TOKEN_LIMITS.keepToolTurns),
    cliFoldAtPercent: Math.min(100, num(raw.cliFoldAtPercent, DEFAULT_INCODE_TOKEN_LIMITS.cliFoldAtPercent)),
  };
}

export function loadIncodeTokenLimits(): IncodeTokenLimits {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) return cachedValue;
    cachedRaw = raw;
    cachedValue = raw ? normalizeLimits(JSON.parse(raw) as Partial<IncodeTokenLimits>) : DEFAULT_INCODE_TOKEN_LIMITS;
    return cachedValue;
  } catch {
    return DEFAULT_INCODE_TOKEN_LIMITS;
  }
}

function writeLocalLimits(limits: IncodeTokenLimits): void {
  const normalized = normalizeLimits(limits);
  const raw = JSON.stringify(normalized);
  cachedRaw = raw;
  cachedValue = normalized;
  try {
    localStorage.setItem(STORAGE_KEY, raw);
  } catch {
    // Ignore storage quota failures.
  }
  emit();
}

export function subscribeIncodeTokenLimits(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function syncIncodeTokenLimits(): Promise<IncodeTokenLimits> {
  try {
    const remote = await invoke<IncodeTokenLimits | undefined>("incode_token_limits");
    if (remote && typeof remote === "object") {
      const next = normalizeLimits(remote);
      writeLocalLimits(next);
      return next;
    }
  } catch {
    // Non-Tauri or test environment without `incode_token_limits` handler: keep local copy.
  }
  return loadIncodeTokenLimits();
}

export async function saveIncodeTokenLimits(patch: Partial<IncodeTokenLimits>): Promise<IncodeTokenLimits> {
  const next = normalizeLimits({ ...loadIncodeTokenLimits(), ...patch });
  writeLocalLimits(next);
  try {
    await invoke<IncodeTokenLimits | undefined>("incode_token_limits_set", { limits: next });
  } catch {
    // Non-Tauri or mocked test environment: local state is already updated.
  }
  return next;
}
