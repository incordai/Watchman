// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ContextUsage } from "../model/contextUsage";
import { ContextMeter } from "./ContextMeter";

function circles(usage: ContextUsage): number {
  const markup = renderToStaticMarkup(createElement(ContextMeter, { usage }));
  return markup.split("<circle").length - 1;
}

describe("ContextMeter", () => {
  it("draws no progress arc on an empty ring, so no round-cap dot shows", () => {
    // After a compaction the ring stays, empty, until the next reading.
    expect(circles({ used: 50_000, window: 200_000, compacted: true })).toBe(1);
    expect(circles({ used: 0, window: 200_000 })).toBe(1);
  });

  it("draws the progress arc once any context is used", () => {
    expect(circles({ used: 50_000, window: 200_000 })).toBe(2);
  });
});
