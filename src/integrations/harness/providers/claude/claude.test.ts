// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { expect, it } from "vitest";
import { contextWindowUnknownDetail } from "./claude";

it("names the main loop's model and the ledger when a level has no window", () => {
  const rec = { modelUsage: { "claude-opus-5-5": {}, "claude-haiku-5-5": {} } };
  expect(contextWindowUnknownDetail({ used: 80_176 }, rec, "claude-opus-5-5")).toBe(
    'model=claude-opus-5-5 ledger=["claude-opus-5-5","claude-haiku-5-5"] used=80176',
  );
});

it("says nothing when the window is known or nothing was used", () => {
  expect(contextWindowUnknownDetail({ used: 80_176, window: 1_000_000 }, {}, "m")).toBeNull();
  expect(contextWindowUnknownDetail({ window: 1_000_000 }, {}, "m")).toBeNull();
  expect(contextWindowUnknownDetail(undefined, {}, "m")).toBeNull();
});
