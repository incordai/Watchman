// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Orders two versions written as lists of numbers (`[5, 5]` > `[5]` > `[4, 8]`; a missing
 * number is 0): negative when `a` is older, positive when newer, 0 when equal. Each provider
 * reads its own model ids into such lists (`providers/<name>/<name>Newest.ts`); used by their
 * `newest…Model` and tested in `modelNewest.test.ts`.
 */
export function compareVersions(a: readonly number[], b: readonly number[]): number {
  for (let at = 0; at < Math.max(a.length, b.length); at += 1) {
    const difference = (a[at] ?? 0) - (b[at] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}
