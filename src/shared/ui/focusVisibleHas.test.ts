// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { expect, it } from "vitest";

// WebKit re-applies :focus-visible to the focused element on every key press.
// For a :has() that is not on the styled element itself (group-has-*,
// peer-has-*), Safari 26's WebKit then re-checks every element in the page.
// A bare `:has(:focus-visible)` matches the composer's textarea too, so each
// keystroke walked the whole transcript. Naming the element keeps typing out.
// The project rail (`app/shell/ProjectRail.tsx`) is where these variants live.
const sources = import.meta.glob(
  ["../../**/*.{ts,tsx}", "!../../**/*.test.{ts,tsx}"],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;

it("keeps a bare :focus-visible out of group-has and peer-has variants", () => {
  const offenders = Object.keys(sources).filter((path) =>
    /\b(?:group|peer)-has-\[:focus-visible\]/.test(sources[path]),
  );
  expect(Object.keys(sources).length).toBeGreaterThan(100);
  expect(offenders).toEqual([]);
});
