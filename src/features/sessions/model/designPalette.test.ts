// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { fetchPaletteSwatches, swatchesOf } from "./designPalette";

/*
 * The question card's colour set comes from the engine (the owner, 2026-11-15: the swatches the owner
 * sees are the colours written into DESIGN.md).
 */

describe("a palette option's swatches", () => {
  it("are the engine's two rows, hex colours only", () => {
    expect(swatchesOf({ swatches: ["#FAFAFA", "#1d4ed8", "red"], darkSwatches: ["#0b1020", "#93c5fd"] })).toEqual({
      swatches: ["#fafafa", "#1d4ed8"],
      darkSwatches: ["#0b1020", "#93c5fd"],
    });
    expect(swatchesOf({ swatches: ["#fff"] })).toBeNull();
    expect(swatchesOf(undefined)).toBeNull();
  });

  // Fails if the card asks anything but the engine's palette route for its seed, asks it twice, or keeps a failure.
  it("are asked of the engine's palette route once per seed, and a failure is asked again", async () => {
    const ask = vi.fn(async (path: string) => {
      expect(path).toBe("/v1/design/palette?seed=%231d4ed8");
      return { swatches: ["#ffffff"], darkSwatches: ["#000000"] };
    });
    expect(await fetchPaletteSwatches("#1d4ed8", ask)).toEqual({ swatches: ["#ffffff"], darkSwatches: ["#000000"] });
    await fetchPaletteSwatches("#1d4ed8", ask);
    expect(ask).toHaveBeenCalledTimes(1);
    const down = vi.fn(async () => {
      throw new Error("engine down");
    });
    expect(await fetchPaletteSwatches("tech", down)).toBeNull();
    await Promise.resolve();
    expect(await fetchPaletteSwatches("tech", down)).toBeNull();
    expect(down).toHaveBeenCalledTimes(2);
  });
});
