// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * The research window: how many days back evidence may be. One setting
 * (Settings › Research, researchSettings.ts) that every source's date filter
 * (sources/*.ts via `inWindow`), the recency score (scoring.ts `recency`) and
 * the findings' wording (findings.ts `windowLabel`) read; nothing else names a
 * number of days.
 */

/** The windows Settings offers; anything else read back is replaced by the default. */
export const WINDOW_CHOICES = [7, 14, 30, 90] as const;
export const DEFAULT_WINDOW_DAYS = 30;

const DAY_MS = 86_400_000;

/** A stored window, or the default when it is not one of the choices. */
export function windowDays(raw: unknown): number {
  return WINDOW_CHOICES.includes(raw as (typeof WINDOW_CHOICES)[number]) ? (raw as number) : DEFAULT_WINDOW_DAYS;
}

/** The window's first moment, in ms. */
export function windowStart(now: number, days: number): number {
  return now - days * DAY_MS;
}

/** Whether `iso` falls inside the window. An unreadable date does not: it is dropped, never let through. */
export function inWindow(iso: string | null, now: number, days: number): boolean {
  if (!iso) return false;
  const at = Date.parse(iso);
  // A day's grace past "now" for clocks and time zones.
  return Number.isFinite(at) && at >= windowStart(now, days) && at <= now + DAY_MS;
}

/** Whole days between `iso` and now (0 for today or a date a little ahead). */
export function ageDays(iso: string, now: number): number {
  return Math.max(0, Math.floor((now - Date.parse(iso)) / DAY_MS));
}

const UNIT_MS: Record<string, number> = {
  s: 1_000,
  second: 1_000,
  min: 60_000,
  minute: 60_000,
  m: 60_000,
  h: 3_600_000,
  hr: 3_600_000,
  hour: 3_600_000,
  d: DAY_MS,
  day: DAY_MS,
  w: 7 * DAY_MS,
  wk: 7 * DAY_MS,
  week: 7 * DAY_MS,
  mo: 30 * DAY_MS,
  month: 30 * DAY_MS,
  y: 365 * DAY_MS,
  yr: 365 * DAY_MS,
  year: 365 * DAY_MS,
};

/**
 * A relative age as YouTube writes it ("2w ago", "3 days ago", "Streamed 5
 * hours ago") turned into an ISO date, or null when it can't be read.
 */
export function relativeDate(text: string, now: number): string | null {
  const match = /(\d+)\s*([a-z]+?)s?\s+ago/i.exec(text);
  if (!match) return null;
  const unit = UNIT_MS[match[2]!.toLowerCase()];
  if (!unit) return null;
  return new Date(now - Number(match[1]) * unit).toISOString();
}

/** "the last 30 days", as the findings and the prompt word it. */
export function windowLabel(days: number): string {
  return `the last ${days} days`;
}
