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
        ...("spent" in entry ? { spent: number(entry.spent) } : {}),
        ...(typeof entry.error === "string" ? { error: entry.error } : {}),
      },
    ];
  });
}

let apiCredits: ApiCredit[] = [];

/** Ask the engine for the API balances again; a failed read keeps the last ones. */
export function refreshApiCredits(fetch: () => Promise<unknown> = () => engineJson(ENGINE_API.settings.apiCredits)): Promise<void> {
  return fetch().then(
    (value) => {
      apiCredits = readApiCredits(value);
      listeners.forEach((listener) => listener());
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
        listeners.forEach((listener) => listener());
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
  inflight = null;
  listeners.clear();
}
