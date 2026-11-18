// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_ARCADE_COLOURS,
  hexRgb,
  loadArcadeColours,
  paletteFor,
  rgbHex,
  saveArcadeColours,
} from "./arcadeColourMode";
import { arcadePalette, type Rgb } from "./arcadePalette";
import { ARCADE_TINTS } from "./gridArcade";

const ACCENT: Rgb = [240, 120, 40];
const THEME: Rgb = [60, 120, 220];

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("how the games are coloured", () => {
  it("follows the owner's accent in colour mode, as before", () => {
    expect(paletteFor({ mode: "colour", picked: "" }, ACCENT, THEME)).toEqual(arcadePalette(ACCENT, THEME));
  });

  it("paints everything in the text colour in black and white", () => {
    expect(paletteFor({ mode: "mono", picked: "#22aa55" }, ACCENT, THEME)).toEqual([]);
  });

  it("builds every shade from the picked colour, its first slot the colour itself", () => {
    const palette = paletteFor({ mode: "pick", picked: "#22aa55" }, ACCENT, THEME);
    expect(palette).toHaveLength(ARCADE_TINTS);
    expect(palette[0]).toBe("34, 170, 85");
    expect(palette).not.toEqual(arcadePalette(ACCENT, THEME));
  });

  it("uses the accent while nothing has been picked yet", () => {
    expect(paletteFor({ mode: "pick", picked: "" }, ACCENT, THEME)).toEqual(arcadePalette(ACCENT, THEME));
  });
});

describe("the colour choice is remembered", () => {
  it("comes back as it was saved", () => {
    saveArcadeColours({ mode: "pick", picked: "#22aa55" });
    expect(loadArcadeColours()).toEqual({ mode: "pick", picked: "#22aa55" });
  });

  it("falls back to colour mode for anything it cannot read", () => {
    localStorage.setItem("watchman.arcadeColours", JSON.stringify({ mode: "neon", picked: "red" }));
    expect(loadArcadeColours()).toEqual(DEFAULT_ARCADE_COLOURS);
  });

  it("reads and writes the picker's hex form", () => {
    expect(hexRgb("#22AA55")).toEqual([34, 170, 85]);
    expect(rgbHex([34, 170, 85])).toBe("#22aa55");
    expect(hexRgb("rgb(1,2,3)")).toBeNull();
  });
});
