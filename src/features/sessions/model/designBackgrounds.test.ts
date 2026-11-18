// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { backgroundsOf, fetchBackgrounds, picksOf, picksText, styleOf } from "./designBackgrounds";

const grid = {
  id: "top-fade-grid",
  name: "Top Fade Grid",
  mode: "light",
  base: "#f8fafc",
  style: [
    ["background-image", "linear-gradient(to right, #e2e8f0 1px, transparent 1px)"],
    ["background-size", "20px 30px"],
    ["-webkit-mask-image", "radial-gradient(ellipse 70% 60% at 50% 0%, #000 60%, transparent 100%)"],
  ],
};

describe("the engine's page backgrounds", () => {
  it("keeps a safe background whole and draws it with its base colour first", () => {
    const [bg] = backgroundsOf({ backgrounds: [grid] });
    expect(bg).toEqual(grid);
    expect(styleOf(bg!)).toEqual({
      backgroundColor: "#f8fafc",
      backgroundImage: "linear-gradient(to right, #e2e8f0 1px, transparent 1px)",
      backgroundSize: "20px 30px",
      WebkitMaskImage: "radial-gradient(ellipse 70% 60% at 50% 0%, #000 60%, transparent 100%)",
    });
  });

  // Whatever the engine sends is drawn in Watchman's own page: nothing that fetches, escapes its declaration or sets
  // a property a background has no need of.
  it("drops a background with anything unsafe in it", () => {
    const bad = [
      { ...grid, id: "a", style: [["background-image", "url(https://example.invalid/x.png)"]] },
      { ...grid, id: "b", style: [["background", "red; position: fixed"]] },
      { ...grid, id: "c", style: [["position", "fixed"]] },
      { ...grid, id: "d", mode: "dim" },
      { ...grid, id: "e", base: "red" },
      { ...grid, id: "F G" },
      { ...grid, id: "h", style: [] },
    ];
    expect(backgroundsOf({ backgrounds: [...bad, grid] }).map((bg) => bg.id)).toEqual(["top-fade-grid"]);
    expect(backgroundsOf(null)).toEqual([]);
  });

  it("writes the picks as DESIGN.md's lines and reads them back", () => {
    const text = picksText({ light: "teal-glow", dark: "azure-depths" });
    expect(text).toBe("page-background-light: teal-glow, page-background-dark: azure-depths");
    expect(picksOf(text)).toEqual({ light: "teal-glow", dark: "azure-depths" });
    expect(picksText({ dark: "azure-depths" })).toBe("page-background-dark: azure-depths");
    expect(picksOf("")).toEqual({});
  });

  it("asks the engine once, and again after it could not say", async () => {
    const down = vi.fn(async () => {
      throw new Error("engine down");
    });
    expect(await fetchBackgrounds(down)).toEqual([]);
    const up = vi.fn(async () => ({ backgrounds: [grid] }));
    expect(await fetchBackgrounds(up)).toHaveLength(1);
    expect(await fetchBackgrounds(up)).toHaveLength(1);
    expect(up).toHaveBeenCalledOnce();
  });
});
