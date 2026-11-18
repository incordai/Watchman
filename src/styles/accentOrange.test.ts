// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The app's one orange (the owner, 2026-10-29: "use the Claude orange
 * #d97757 everywhere, the spinner logo also"): the accent until the owner
 * picks their own in Appearance, the links of both themes, and the light
 * through the wordmark's gaps. Read from the shipped files themselves.
 */

const ORANGE = "#d97757";
const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("the app's orange", () => {
  const css = read("src/styles/index.css");

  it("is the accent until the owner picks another", () => {
    expect(css).toContain(`--color-accent: var(--user-accent-color, ${ORANGE});`);
  });

  it("is every link colour and the wordmark's light, with no other orange left", () => {
    const links = [...css.matchAll(/--link-color:\s*([^;]+);/g)].map((m) => m[1]!.trim());
    expect(links.length).toBeGreaterThan(0);
    expect(new Set(links)).toEqual(new Set([ORANGE]));
    // The logo's own tint (owner 2026-10-29: Claude's thin logo reads softer than our solid petals).
    expect(css).toContain("--color-logo: color-mix(in srgb, var(--color-accent) 85%, white);");
    expect(css).toContain("drop-shadow(0 0 6px var(--color-logo))");
    expect(read("src/shared/ui/IncordLogo.tsx")).toContain('style={{ stroke: "var(--color-logo)" }}');
    expect(css).not.toMatch(/#ff7a1a|#fdba74|#c2410c|hsl\(24 94% 58%\)|hsl\(21 90% 40%\)/i);
    const mentions = [...css.matchAll(/--color-mention:\s*([^;]+);/g)].map((m) => m[1]!.trim());
    expect(new Set(mentions)).toEqual(new Set(["var(--color-accent)"]));
  });

  it("colours the turning logo whatever the text around it", () => {
    expect(read("src/features/sessions/ui/TerminalSpinner.tsx")).toMatch(/<IncordMark className="[^"]*\btext-logo\b/);
    expect(read("src/features/minibar/ui/MiniBar.tsx")).toMatch(/animate-spin text-logo/);
    // The INCORD wordmark is the exception: the theme's text colour (ecb6b477).
    expect(read("src/app/shell/RailPageMenu.tsx")).toMatch(/<IncordWordmark className="[^"]*\btext-content\b/);
    expect(read("src/app/shell/CompactProjectRail.tsx")).toMatch(/<IncordMark className="size-6 text-logo group-hover\/logo:animate-spin/);
  });

  // The app's own icon (the owner, 2026-10-29: "even the app logo"): every
  // icon file is generated from this source (`npx tauri icon`).
  it("is the app icon's one colour, every petal solid", () => {
    const icon = read("src-tauri/icons/source/watchman.svg");
    const fills = [...icon.matchAll(/fill="([^"]+)"/g)].map((m) => m[1]);
    expect(fills.length).toBeGreaterThan(0);
    expect(new Set(fills)).toEqual(new Set([ORANGE]));
    expect(icon).not.toMatch(/fill-opacity="0/);
  });
});
