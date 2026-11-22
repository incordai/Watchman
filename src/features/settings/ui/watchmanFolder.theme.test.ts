// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * THE FOLDER FOLLOWS THE APP'S THEME (the owner, 2026-11-21): a light folder on the light theme, a dark one on the dark theme,
 * never the opposite of the page, from the same tokens the rest of the app uses (`--color-background-base`, `--color-content`,
 * `--color-accent`), no fixed hex. The page's colours here are stand-ins for each theme's tokens; the folder's own declarations
 * are read from `watchmanFolder.css` and worked out with the real `color-mix` rule (sRGB, premultiplied), so a fixed fill, or a
 * mix that lands on the wrong side of the page, fails.
 */

const CSS = readFileSync("src/features/settings/ui/watchmanFolder.css", "utf8");
const PAGE = readFileSync("src/features/settings/ui/ServicesPage.tsx", "utf8");
const FOLDER = readFileSync("src/features/settings/ui/WatchmanFolder.tsx", "utf8");

type Color = { r: number; g: number; b: number; a: number };
const rgb = (hex: string): Color => ({ r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16), a: 1 });

/** The two themes' tokens, as the app defines them (`styles/index.css`): the page, and the ink on it. */
const THEMES = {
  dark: { "--color-background-base": rgb("#0f0f10"), "--color-content": rgb("#ededed") },
  light: { "--color-background-base": rgb("#f6f6f7"), "--color-content": rgb("#1b1b1d") },
};
type Tokens = (typeof THEMES)["dark"];

/** Splits `a, b, c` at the commas outside brackets. */
function args(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let at = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")") depth -= 1;
    else if (text[i] === "," && depth === 0) {
      out.push(text.slice(at, i).trim());
      at = i + 1;
    }
  }
  out.push(text.slice(at).trim());
  return out;
}

/** A colour value of the folder's CSS: a theme token, `transparent`, a reference to another folder variable, or a `color-mix` of them. */
function resolve(value: string, tokens: Tokens, vars: Record<string, string>): Color {
  const v = value.trim();
  const token = v.match(/^var\((--color-[a-z-]+)\)$/);
  if (token) return tokens[token[1] as keyof Tokens];
  const own = v.match(/^var\((--[a-z-]+)\)$/);
  if (own) return resolve(vars[own[1]!]!, tokens, vars);
  if (v === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  const mix = v.match(/^color-mix\(in srgb,\s*(.*)\)$/s);
  if (!mix) throw new Error(`a colour that is not from the theme's tokens: ${v}`);
  const [first, second] = args(mix[1]!);
  const part = (text: string) => {
    const m = text.match(/^(.*?)(?:\s+(\d+(?:\.\d+)?)%)?$/s)!;
    return { color: resolve(m[1]!, tokens, vars), share: m[2] === undefined ? undefined : Number(m[2]) / 100 };
  };
  const a = part(first!);
  const b = part(second!);
  const pa = a.share ?? 1 - (b.share ?? 0.5);
  const pb = b.share ?? 1 - pa;
  const alpha = a.color.a * pa + b.color.a * pb;
  const mixChannel = (ca: number, cb: number) => (alpha === 0 ? 0 : (ca * a.color.a * pa + cb * b.color.a * pb) / alpha);
  return { r: mixChannel(a.color.r, b.color.r), g: mixChannel(a.color.g, b.color.g), b: mixChannel(a.color.b, b.color.b), a: alpha };
}

/** Relative luminance, 0 (black) to 1 (white), of `c` laid over `page`. */
function luminance(c: Color, page: Color): number {
  const over = (top: number, below: number) => top * c.a + below * (1 - c.a);
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(over(c.r, page.r)) + 0.7152 * lin(over(c.g, page.g)) + 0.0722 * lin(over(c.b, page.b));
}

/** The folder's own variables, from its first rule. */
function folderVars(): Record<string, string> {
  const rule = CSS.match(/\.wm-folder\s*\{([\s\S]*?)\n\}/)![1]!.replace(/\/\*[\s\S]*?\*\//g, "");
  const vars: Record<string, string> = {};
  for (const m of rule.matchAll(/(--[a-z-]+):\s*([^;]+);/g)) vars[m[1]!] = m[2]!.trim().replace(/\s+/g, " ");
  return vars;
}

const COLOUR_VARS = ["--back-fill", "--flap-fill", "--flap-stroke", "--card-fill", "--card-stroke", "--card-ink", "--card-ink-muted"];

describe("the folder's colours", () => {
  // Fails if any of the folder's colours is a fixed value instead of the theme's tokens (the old black back, #f1f1f1 card).
  it("are made only from the theme's tokens, with no fixed colour", () => {
    const vars = folderVars();
    for (const name of COLOUR_VARS) {
      expect(vars[name], `${name} is declared`).toBeDefined();
      expect(vars[name], `${name} has no fixed colour`).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\b(black|white)\b/i);
      expect(vars[name], `${name} reads a theme token`).toMatch(/var\(--color-(background-base|content)\)/);
    }
    expect(vars["--back-inset-shadow"]).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(/i);
    expect(vars["--back-inset-shadow"]).toMatch(/var\(--color-content\)/);
    // No fixed black or grey fill anywhere in the file's folder rules, and the front's words are the theme's ink.
    expect(CSS.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/#(000|000000|292929|f1f1f1|979797|e0e0e0|fff|ffffff)\b/i);
    expect(CSS).toMatch(/\.wm-front\s*\{[^}]*color:\s*var\(--color-content\)/);
  });

  // Fails if the folder is dark on the light theme or light on the dark one, or loses the page's side of the line.
  it("make a dark folder on the dark theme and a light one on the light theme, never the page's opposite", () => {
    const vars = folderVars();
    const dark = THEMES.dark["--color-background-base"];
    const light = THEMES.light["--color-background-base"];
    const at = (theme: keyof typeof THEMES, name: string) => luminance(resolve(vars[name]!, THEMES[theme], vars), THEMES[theme]["--color-background-base"]);

    for (const name of ["--back-fill", "--card-fill"]) {
      expect(at("dark", name), `${name} on the dark theme`).toBeLessThan(0.25);
      expect(at("light", name), `${name} on the light theme`).toBeGreaterThan(0.6);
      // On the page's own side: within a step of its luminance, so it is a surface of the page, not an inversion of it.
      expect(Math.abs(at("dark", name) - luminance(dark, dark)), `${name} against the dark page`).toBeLessThan(0.3);
      expect(Math.abs(at("light", name) - luminance(light, light)), `${name} against the light page`).toBeLessThan(0.3);
    }
    // The ink on a card, and the words on the front, are readable against it in both themes.
    for (const theme of ["dark", "light"] as const) {
      const card = at(theme, "--card-fill");
      const ink = at(theme, "--card-ink");
      expect(Math.abs(ink - card), `ink on the card, ${theme}`).toBeGreaterThan(0.5);
    }
    // And it really is the theme, not a constant: the back differs between the two.
    expect(at("light", "--back-fill") - at("dark", "--back-fill")).toBeGreaterThan(0.5);
  });

  // Fails if the connectors, packets, ring or words use a fixed colour, so they would not follow the switch.
  it("are the connectors' and the folder fronts' too: theme classes only, no white, black or hex", () => {
    for (const [name, source] of [["ServicesPage.tsx", PAGE], ["WatchmanFolder.tsx", FOLDER]] as const) {
      const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      expect(code, `${name} has no fixed colour`).not.toMatch(/#[0-9a-fA-F]{3,8}["'`\s;)]|\b(?:text|bg|fill|stroke|border)-(?:white|black)\b|\b(?:text|bg|border)-white\//);
    }
    for (const token of ["stroke-accent", "stroke-content", "fill-accent"]) expect(PAGE, token).toContain(token);
  });
});
