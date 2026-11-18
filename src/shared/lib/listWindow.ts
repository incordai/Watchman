// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/** First paint of progressively mounted lists. */
export const LIST_PAGE_SIZE = 32;

/** Number of leading items to mount, optionally including a required item. */
export function listWindowSize(
  total: number,
  requested: number,
  requiredIndex = -1,
): number {
  if (total <= 0) return 0;
  return Math.min(
    total,
    Math.max(LIST_PAGE_SIZE, requested, requiredIndex + 1),
  );
}
