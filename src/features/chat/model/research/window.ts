// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * The research window: how far back evidence may be, from intraday (4h, 12h,
 * 24h default) to multi-week/quarter (7d, 14d, 30d, 90d). One setting
 * (Settings › Research, researchSettings.ts) that every source's date filter
 * (sources/*.ts via `inWindow`), the recency score (scoring.ts `recency`) and
 * the findings' wording (findings.ts `windowLabel`) read.
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** The windows Settings offers, in whole hours (4h, 12h, 24h default, 7d, 14d, 30d, 90d). */
export const WINDOW_HOUR_CHOICES = [4, 12, 24, 168, 336, 720, 2160] as const;
export type WindowHours = (typeof WINDOW_HOUR_CHOICES)[number];
export const DEFAULT_WINDOW_HOURS: WindowHours = 24;

/** Same windows expressed in days (fractional for sub-day: 4/24, 12/24, 1, 7, 14, 30, 90). */
export const WINDOW_CHOICES = [4 / 24, 12 / 24, 1, 7, 14, 30, 90] as const;
export const DEFAULT_WINDOW_DAYS = 1;

/** Match a stored day count (exact or within float tolerance for 4/24, 12/24) to a known choice. */
export function windowDays(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return DEFAULT_WINDOW_DAYS;
  const hit = WINDOW_CHOICES.find((choice) => Math.abs(choice - raw) < 1e-4);
  return hit ?? DEFAULT_WINDOW_DAYS;
}

/** Match a stored hour count (4, 12, 24, 168, 336, 720, 2160) to a known choice. */
export function windowHours(raw: unknown): WindowHours {
  if (typeof raw === "number" && WINDOW_HOUR_CHOICES.includes(raw as WindowHours)) {
    return raw as WindowHours;
  }
  return DEFAULT_WINDOW_HOURS;
}

/** Convert days (possibly fractional like 4/24) to rounded whole hours (min 1). */
export function daysToHours(days: number): number {
  return Math.max(1, Math.round(days * 24));
}

/** Shorthand timing token sent to the engine (`"4h"`, `"12h"`, `"24h"`, `"7d"`, `"30d"`). */
export function windowToken(days: number): string {
  const hours = daysToHours(days);
  if (hours <= 48 || hours % 24 !== 0) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** Short label for segmented controls (`"4h"`, `"12h"`, `"24h"`, `"7d"`, `"14d"`, `"30d"`, `"90d"`). */
export function windowShortLabel(days: number): string {
  return windowToken(days);
}

/** Status/task prefix wording: `"Last 4h"`, `"Last 24h"`, `"Last 14 days"`. */
export function windowHeading(days: number): string {
  const hours = daysToHours(days);
  if (hours <= 24 || hours % 24 !== 0) return `Last ${hours}h`;
  return `Last ${Math.round(hours / 24)} days`;
}

/** The window's first moment, in ms. */
export function windowStart(now: number, days: number): number {
  return now - days * DAY_MS;
}

/** Whether `iso` falls inside the window. An unreadable date does not: it is dropped, never let through. */
export function inWindow(iso: string | null, now: number, days: number): boolean {
  if (!iso) return false;
  const at = Date.parse(iso);
  // Grace past "now" for clocks and time zones (1h for sub-day windows, 1d for multi-day).
  const grace = days < 1 ? HOUR_MS : DAY_MS;
  return Number.isFinite(at) && at >= windowStart(now, days) && at <= now + grace;
}

/** Whole days between `iso` and now (0 for today or a date a little ahead). */
export function ageDays(iso: string, now: number): number {
  return Math.max(0, Math.floor((now - Date.parse(iso)) / DAY_MS));
}

/** Fractional hours between `iso` and now (0 for now or a date a little ahead). */
export function ageHours(iso: string, now: number): number {
  return Math.max(0, (now - Date.parse(iso)) / HOUR_MS);
}

const UNIT_MS: Record<string, number> = {
  s: 1_000,
  second: 1_000,
  min: 60_000,
  minute: 60_000,
  m: 60_000,
  h: HOUR_MS,
  hr: HOUR_MS,
  hour: HOUR_MS,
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

/** "the last 24 hours", "the last 4 hours", or "the last 30 days", as findings and prompts word it. */
export function windowLabel(days: number): string {
  const hours = daysToHours(days);
  if (hours <= 24 || hours % 24 !== 0) {
    return hours === 1 ? "the last hour" : `the last ${hours} hours`;
  }
  const wholeDays = Math.round(hours / 24);
  return wholeDays === 1 ? "the last 24 hours" : `the last ${wholeDays} days`;
}
