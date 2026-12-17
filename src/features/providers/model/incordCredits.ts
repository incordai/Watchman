// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useSyncExternalStore } from "react";
import { ENGINE_API } from "../../../config/engineApi";
import { engineJson } from "../../memory/model/memoryEngine";

/*
 * THE INCORD API CREDIT BALANCE, IN THE FOOTER (the owner, 2026-11-27: an Incode session's footer shows the Incord
 * credits beside every CLI's limits, and updates by itself every 10 minutes). Read from the engine
 * (`ENGINE_API.settings.llm`, which asks the Incord service with the linked account's key and never returns the key).
 */

/** The balance as the footer shows it: known in USD, not readable now, or no Incord key at all. */
export type IncordCredits =
  | { status: "ok"; usd: number }
  | { status: "unknown" }
  | { status: "no-key" };

/** What one API service's key has left: an amount, no cap, or why it could not be read. */
export type ApiCredit = {
  title: string;
  /** Route id in Incode admin.json (e.g. `anthropic`, `zai`, `openrouter`, `atlascloud`, `fal`, `runware`). */
  route?: string;
  left: number | null;
  limited: boolean;
  /** True when the provider's API key is connected but the vendor exposes no live balance endpoint. */
  connected?: boolean;
  /** True when the provider has an active free-tier key/quota (e.g. Gemini AI Studio Free or Z.ai Flash). */
  freeTier?: boolean;
  /** This month's spending in USD, for a service that reports spending instead of a balance; null when unread. */
  spent?: number | null;
  error?: string;
};

/** The engine's API balances as the footer lists them; anything unreadable is left out. Pure. */
export function readApiCredits(value: unknown): ApiCredit[] {
  const list = value && typeof value === "object" ? (value as { sources?: unknown }).sources : undefined;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item): ApiCredit[] => {
    const entry = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
    if (typeof entry.title !== "string" || !entry.title.trim()) return [];
    const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
    return [
      {
        title: entry.title.trim(),
        ...(typeof entry.route === "string" && entry.route.trim() ? { route: entry.route.trim() } : {}),
        left: number(entry.left),
        limited: entry.limited !== false,
        ...(entry.connected === true ? { connected: true } : {}),
        ...(entry.free_tier === true || entry.freeTier === true ? { freeTier: true } : {}),
        ...("spent" in entry ? { spent: number(entry.spent) } : {}),
        ...(typeof entry.error === "string" ? { error: entry.error } : {}),
      },
    ];
  });
}

/** Topic: passive API route failure tracking */
let apiCredits: ApiCredit[] = [];
/** Topic: passive API route failure tracking */
const runtimeRouteErrors = new Map<string, string>();
/** Topic: passive API route failure tracking */
let creditsRevision = 0;

/** Topic: passive API route failure tracking */
function bumpCreditsRevision(): void {
  creditsRevision += 1;
  listeners.forEach((listener) => listener());
}

/** Topic: passive API route failure tracking */
function mergeRuntimeErrors(rows: readonly ApiCredit[]): ApiCredit[] {
  if (runtimeRouteErrors.size === 0) return [...rows];
  const merged = rows.map((entry) => {
    const key = entry.route?.toLowerCase();
    const err = key ? runtimeRouteErrors.get(key) : undefined;
    return err && !entry.error ? { ...entry, error: err } : entry;
  });
  for (const [route, error] of runtimeRouteErrors) {
    const exists = merged.some(
      (entry) => entry.route?.toLowerCase() === route || entry.title.toLowerCase().startsWith(route),
    );
    if (!exists) {
      merged.push({ title: route, route, left: null, limited: false, connected: true, error });
    }
  }
  return merged;
}

/**
 * Topic: passive API route failure tracking
 * Whether an upstream API error text indicates an invalid key, depleted credits, or a 429 rate/quota limit.
 */
export function isApiAccountOrLimitError(error: string): boolean {
  const low = error.toLowerCase();
  return [
    "401",
    "402",
    "403",
    "429",
    "unauthorized",
    "invalid api key",
    "authentication",
    "credit balance is too low",
    "insufficient credits",
    "insufficient balance",
    "insufficient_quota",
    "quota exceeded",
    "rate limit",
    "too many requests",
    "billing",
  ].some((needle) => low.includes(needle));
}

/**
 * Topic: passive API route failure tracking
 * Record a passive runtime error from a real API request (zero extra model calls) and sync it to the engine.
 */
export function noteApiRouteError(route: string, error: string): void {
  const clean = route.trim().toLowerCase();
  const detail = error.trim().slice(0, 240);
  if (!clean || !detail || !isApiAccountOrLimitError(detail)) return;
  runtimeRouteErrors.set(clean, detail);
  apiCredits = mergeRuntimeErrors(
    apiCredits.map((entry) => {
      if (entry.route?.toLowerCase() === clean || entry.title.toLowerCase().startsWith(clean)) {
        const { error: _old, ...rest } = entry;
        return rest;
      }
      return entry;
    }),
  );
  bumpCreditsRevision();
  void engineJson(ENGINE_API.settings.apiCreditsFailure, { json: { route: clean, error: detail } }).catch(() => undefined);
}

/**
 * Topic: passive API route failure tracking
 * Clear a passive runtime error on `route` once a real request succeeds.
 */
export function clearApiRouteError(route: string): void {
  const clean = route.trim().toLowerCase();
  if (!clean) return;
  const hadRuntime = runtimeRouteErrors.delete(clean);
  let cleared = hadRuntime;
  apiCredits = apiCredits.map((entry) => {
    if (
      entry.error &&
      (entry.route?.toLowerCase() === clean || entry.title.toLowerCase().startsWith(clean))
    ) {
      cleared = true;
      const { error: _removed, ...rest } = entry;
      return rest;
    }
    return entry;
  });
  if (!cleared) return;
  bumpCreditsRevision();
  void engineJson(ENGINE_API.settings.apiCreditsFailure, { json: { route: clean, error: "" } }).catch(() => undefined);
}

/** Ask the engine for the API balances again; a failed read keeps the last ones. */
export function refreshApiCredits(fetch: () => Promise<unknown> = () => engineJson(ENGINE_API.settings.apiCredits)): Promise<void> {
  return fetch().then(
    (value) => {
      apiCredits = mergeRuntimeErrors(readApiCredits(value));
      bumpCreditsRevision();
    },
    () => undefined,
  );
}

/** The API balances, read with the Incord one ([`useIncordCredits`]). */
export function useApiCredits(): ApiCredit[] {
  return useSyncExternalStore(subscribe, () => apiCredits, () => apiCredits);
}

/** How often the balance is read again by itself. */
export const CREDITS_REFRESH_MS = 10 * 60_000;

let credits: IncordCredits = { status: "unknown" };
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

/** The engine's answer as the footer's balance. Pure. */
export function readIncordCredits(value: unknown): IncordCredits {
  const body = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  if (body.has_key === false) return { status: "no-key" };
  const usd = body.balance_usd;
  return typeof usd === "number" && Number.isFinite(usd) ? { status: "ok", usd } : { status: "unknown" };
}

/** "$12.34", or "<$0.01" for a balance above zero that rounds to nothing. Pure. */
export function creditsText(usd: number): string {
  if (usd > 0 && usd < 0.01) return "<$0.01";
  return `$${usd.toFixed(2)}`;
}

/** Ask the engine again; one read at a time, and a failed read keeps the last balance. */
export function refreshIncordCredits(fetch: () => Promise<unknown> = () => engineJson(ENGINE_API.settings.llm)): Promise<void> {
  if (inflight) return inflight;
  inflight = fetch()
    .then(
      (value) => {
        const next = readIncordCredits(value);
        // An unreadable answer does not wipe a balance already shown.
        if (next.status === "unknown" && credits.status === "ok") return;
        credits = next;
        bumpCreditsRevision();
      },
      () => undefined,
    )
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Topic: passive API route failure tracking
 * Subscribe to both Incord and per-route API credit/error changes.
 */
export function subscribeCredits(listener: () => void): () => void {
  return subscribe(listener);
}

/**
 * Topic: passive API route failure tracking
 * Monotonic revision counter for `useSyncExternalStore` consumers such as `ModelPicker`.
 */
export function getCreditsRevision(): number {
  return creditsRevision;
}

/** The balance, read when `shown` turns on and every [`CREDITS_REFRESH_MS`] while it stays on. */
export function useIncordCredits(shown: boolean): IncordCredits {
  const value = useSyncExternalStore(subscribe, () => credits, () => credits);
  useEffect(() => {
    if (!shown) return undefined;
    const readAll = () => {
      void refreshIncordCredits();
      void refreshApiCredits();
    };
    readAll();
    const timer = setInterval(readAll, CREDITS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [shown]);
  return value;
}

/** The balance as last read, outside React. */
export function currentIncordCredits(): IncordCredits {
  return credits;
}

/** Per-route API balances as last read, outside React (used by smart fallback pre-checks). */
export function currentApiCredits(): readonly ApiCredit[] {
  return apiCredits;
}

/** Tests: back to nothing read. */
export function resetIncordCreditsForTest(): void {
  credits = { status: "unknown" };
  apiCredits = [];
  runtimeRouteErrors.clear();
  creditsRevision = 0;
  inflight = null;
  listeners.clear();
}
