// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The owner, 2026-10-29: "the play button in light colour is not visible,
// make it a bit more dark in light mode". The ghost was white glass alone.
const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const rule = (css: string, selector: string) =>
  new RegExp(`(^|\\n)${selector.replace(/[.]/g, "\\.")}\\s*\\{([^}]*)\\}`).exec(css)?.[2] ?? "";

describe("the play ghost on each theme", () => {
  const css = read("src/styles/index.css");

  it("draws its tint and rim through the theme's own classes, not fixed white", () => {
    const ghost = read("src/features/terminal/ui/PlayGhost.tsx");
    expect(ghost).toContain('className="play-ghost-tint"');
    expect(ghost).toContain("play-ghost-glass");
    expect(ghost).not.toMatch(/<g fill="white"|drop-shadow-\[/);
  });

  it("is white glass on the dark theme and dark glass on the light one, see-through on both", () => {
    const dark = rule(css, ".play-ghost-tint");
    const light = rule(css, "html.theme-light .play-ghost-tint");
    expect(dark).toMatch(/fill:\s*white/);
    expect(light).toMatch(/fill:\s*rgb\(15 23 42\)/);
    expect(rule(css, "html.theme-light .play-ghost-glass")).toMatch(/rgb\(15 23 42/);
    for (const tint of [dark, light]) {
      const opacity = Number(/fill-opacity:\s*([\d.]+)/.exec(tint)?.[1]);
      expect(opacity).toBeGreaterThan(0);
      expect(opacity).toBeLessThan(0.3);
    }
  });
});
