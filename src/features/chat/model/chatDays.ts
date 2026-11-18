// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * The history sidebar's date groups: Today, Yesterday, Previous 7 days,
 * Previous 30 days, then one group per month — by the local calendar.
 */

export type DayGroup<T> = { label: string; items: T[] };

const startOfDay = (ms: number) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** Which group a moment falls in, relative to `now`. */
export function dayLabel(at: number, now = Date.now()): string {
  const today = startOfDay(now);
  const day = startOfDay(at);
  const days = Math.round((today - day) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return "Previous 7 days";
  if (days < 30) return "Previous 30 days";
  const d = new Date(at);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(undefined, sameYear ? { month: "long" } : { month: "long", year: "numeric" });
}

/** Groups items newest first, keeping each group's items newest first. */
export function groupByDay<T>(items: T[], at: (item: T) => number, now = Date.now()): DayGroup<T>[] {
  const sorted = items.slice().sort((a, b) => at(b) - at(a));
  const groups: DayGroup<T>[] = [];
  for (const item of sorted) {
    const label = dayLabel(at(item), now);
    const last = groups[groups.length - 1];
    if (last?.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }
  return groups;
}
