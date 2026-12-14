// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { compile } from "tailwindcss";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * How see-through the app's surfaces are over the window's native glass, in
 * each theme, worked out from the shipped stylesheet (`styles/index.css`,
 * through Tailwind). The owner, 2026-10-25: "When I change to the light
 * colour, the transparency of the UI is gone." Every glass rule had been
 * scoped to `:not(.theme-light)`, so the light theme painted them solid.
 *
 * happy-dom drops the declarations it cannot parse (`hsl(... / var())`,
 * `color-mix()`), which are exactly the glass ones, so the cascade here is
 * worked out from the CSS text: the rules that match an element, ranked by
 * specificity and then source order, as a browser ranks them.
 */

const ROOT = process.cwd();
const require = createRequire(import.meta.url);
/** The owner's Sidebar opacity: the default (`SIDEBAR_OPACITY_DEFAULT`). */
const SIDEBAR_OPACITY = "0.6";
const SURFACES = ["html", "body", "#root", ".sidebar-glass", ".body-glass"];

type Rule = { selectors: string[]; declarations: Map<string, string>; order: number };
let rules: Rule[] = [];

beforeAll(async () => {
  const compiler = await compile(readFileSync(resolve(ROOT, "src/styles/index.css"), "utf8"), {
    base: resolve(ROOT, "src/styles"),
    loadStylesheet: async (id, base) => {
      // Resolved like an import, so a worktree without its own node_modules
      // finds the checkout's.
      const path = id === "tailwindcss" ? require.resolve("tailwindcss/index.css") : resolve(base, id);
      return { path, base: resolve(path, ".."), content: readFileSync(path, "utf8") };
    },
  });
  rules = parseRules(unlayer(compiler.build([])));
});

/** `css` with its `@layer` blocks opened up in place, keeping rule order. */
function unlayer(source: string): string {
  let out = "";
  const closers: boolean[] = [];
  for (let i = 0; i < source.length; i++) {
    if (source.startsWith("@layer", i)) {
      const end = source.slice(i).search(/[;{]/) + i;
      if (source[end] === "{") closers.push(true);
      i = end;
      continue;
    }
    const ch = source[i];
    if (ch === "{") closers.push(false);
    if (ch === "}" && closers.pop()) continue;
    out += ch;
  }
  return out;
}

/** Splits on `separator` outside brackets and parentheses. */
function splitTop(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (ch === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

/**
 * A rule's declarations. Tailwind writes each `color-mix()` as a fallback and
 * then the real value in a nested `@supports (color: color-mix(...))` block.
 * Every webview Watchman runs in has color-mix, so the nested value wins.
 */
function parseBody(body: string): Map<string, string> {
  const declarations = new Map<string, string>();
  const supported: string[] = [];
  let flat = "";
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== "@") {
      flat += body[i];
      continue;
    }
    const open = body.indexOf("{", i);
    let depth = 1;
    let close = open + 1;
    for (; close < body.length && depth > 0; close++) {
      if (body[close] === "{") depth++;
      else if (body[close] === "}") depth--;
    }
    if (body.slice(i, open).includes("color-mix")) supported.push(body.slice(open + 1, close - 1));
    i = close - 1;
  }
  for (const block of [flat, ...supported]) {
    for (const declaration of splitTop(block, ";")) {
      const colon = declaration.indexOf(":");
      if (colon > 0) {
        const value = declaration.slice(colon + 1).replace(/\s+/g, " ").trim();
        declarations.set(declaration.slice(0, colon).trim(), value);
      }
    }
  }
  return declarations;
}

/** The top-level style rules. At-rule blocks (media, keyframes) are skipped. */
function parseRules(css: string): Rule[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Rule[] = [];
  let i = 0;
  while (i < source.length) {
    const open = source.indexOf("{", i);
    if (open < 0) break;
    const prelude = source.slice(i, open).trim();
    let depth = 1;
    let close = open + 1;
    for (; close < source.length && depth > 0; close++) {
      if (source[close] === "{") depth++;
      else if (source[close] === "}") depth--;
    }
    const body = source.slice(open + 1, close - 1);
    // A statement at-rule (`@import x;`) ends before the block it seems to own.
    const statement = prelude.lastIndexOf(";");
    const selectorText = statement >= 0 ? prelude.slice(statement + 1).trim() : prelude;
    if (selectorText && !selectorText.startsWith("@")) {
      out.push({ selectors: splitTop(selectorText, ","), declarations: parseBody(body), order: out.length });
    }
    i = close;
  }
  return out;
}

/** [ids, classes, types], with `:where()` counting nothing. */
function specificity(selector: string): [number, number, number] {
  let text = selector;
  for (let at = text.indexOf(":where("); at >= 0; at = text.indexOf(":where(")) {
    let depth = 0;
    let end = at + 6;
    for (; end < text.length; end++) {
      if (text[end] === "(") depth++;
      else if (text[end] === ")" && --depth === 0) break;
    }
    text = text.slice(0, at) + text.slice(end + 1);
  }
  text = text.replace(/:(not|is|has)\(/g, " ").replace(/\)/g, " ");
  const ids = (text.match(/#[\w-]+/g) ?? []).length;
  const classes = (text.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):[\w-]+/g) ?? []).length;
  const types = (
    text
      .replace(/#[\w-]+|\.[\w-]+|\[[^\]]*\]|::?[\w-]+/g, " ")
      .match(/[a-zA-Z][\w-]*/g) ?? []
  ).length;
  return [ids, classes, types];
}

function matches(element: Element, selector: string): boolean {
  try {
    return element.matches(selector);
  } catch {
    return false;
  }
}

/** Specificity first, then the later rule. */
function outranks(rank: number[], other: number[]): boolean {
  for (let k = 0; k < rank.length; k++) {
    if (rank[k] !== other[k]) return rank[k] > other[k];
  }
  return true;
}

/** The winning value of `property` on `element`, or undefined. */
function cascaded(element: Element, property: string): string | undefined {
  const inline = (element as HTMLElement).style.getPropertyValue(property);
  if (inline) return inline;
  let best: { rank: number[]; value: string } | undefined;
  for (const rule of rules) {
    const value = rule.declarations.get(property);
    if (value === undefined) continue;
    for (const selector of rule.selectors) {
      if (!matches(element, selector)) continue;
      const rank = [...specificity(selector), rule.order];
      if (!best || outranks(rank, best.rank)) best = { rank, value };
    }
  }
  return best?.value;
}

/** `value` with every `var(--x)` replaced by html's value of `--x`. */
function substitute(value: string): string {
  const html = document.documentElement;
  let out = value;
  for (let guard = 0; guard < 20 && out.includes("var("); guard++) {
    out = out.replace(/var\((--[\w-]+)(?:,\s*([^()]*))?\)/g, (_, name: string, fallback?: string) => {
      return cascaded(html, name) ?? fallback ?? "";
    });
  }
  return out;
}

/** Arithmetic inside `calc()`: numbers, + - * / and parentheses. */
function evaluate(expression: string): number {
  const tokens = expression.replace(/calc/g, "").match(/\d*\.?\d+|[-+*/()]/g) ?? [];
  let at = 0;
  const primary = (): number => {
    const token = tokens[at++];
    if (token === "(") {
      const value = sum();
      at++;
      return value;
    }
    if (token === "-") return -primary();
    return Number(token);
  };
  const product = (): number => {
    let value = primary();
    while (tokens[at] === "*" || tokens[at] === "/") {
      value = tokens[at++] === "*" ? value * primary() : value / primary();
    }
    return value;
  };
  const sum = (): number => {
    let value = product();
    while (tokens[at] === "+" || tokens[at] === "-") {
      value = tokens[at++] === "+" ? value + product() : value - product();
    }
    return value;
  };
  return sum();
}

/** The alpha of a background value: 0 is clear, 1 is solid. */
function alpha(value: string): number {
  const resolved = substitute(value).trim();
  if (resolved === "transparent") return 0;
  const mix = resolved.match(/^color-mix\((.*)\)$/s);
  if (mix) {
    const [, color, other] = splitTop(mix[1], ",");
    if (other !== "transparent") return 1;
    const percent = splitTop(color, " ").pop() ?? "100%";
    return evaluate(percent.replace(/%/g, "")) / 100;
  }
  const slash = resolved.match(/^(?:hsla?|rgba?|oklch)\((.*)\)$/s)?.[1]?.split("/");
  if (slash && slash.length > 1) return evaluate(slash[slash.length - 1]);
  return 1;
}

function background(selector: string): string {
  const element = document.querySelector(selector);
  if (!element) throw new Error(`no ${selector}`);
  const value = cascaded(element, "background") ?? cascaded(element, "background-color");
  if (value === undefined) throw new Error(`no background on ${selector}`);
  return value;
}

function surfaceAlpha(selector: string, theme: "dark" | "light", glass = true): number {
  const html = document.documentElement;
  html.className = [glass && "has-native-glass", "glass-body", theme === "light" && "theme-light"]
    .filter(Boolean)
    .join(" ");
  html.style.setProperty("--sidebar-opacity", SIDEBAR_OPACITY);
  // A fresh body: happy-dom keeps a descendant's match results when only an
  // ancestor's class changes.
  const body = document.createElement("body");
  body.innerHTML = `<div id="root"><div class="sidebar-glass"></div><div class="body-glass"></div><div class="popover-backdrop"></div><div data-composer-box></div><div class="btw-morph-frame"></div></div>`;
  html.replaceChild(body, document.body);
  return alpha(background(selector));
}

describe("glass in the light theme", () => {
  it("keeps every surface translucent where the dark theme is", () => {
    for (const surface of SURFACES) {
      const dark = surfaceAlpha(surface, "dark");
      expect(dark, `${surface} in dark`).toBeLessThan(1);
      expect(surfaceAlpha(surface, "light"), `${surface} in light`).toBeLessThan(1);
    }
  });

  // The owner, 2026-10-27: light "still not transparent like liquid glass".
  // It had been lifted toward solid (0.6 read as 0.76); now the light panes
  // are exactly as see-through as the dark ones, at the owner's opacity.
  it("makes the light panes as see-through as the dark ones", () => {
    for (const surface of [".sidebar-glass", ".body-glass"]) {
      const dark = surfaceAlpha(surface, "dark");
      const light = surfaceAlpha(surface, "light");
      expect(dark, surface).toBeCloseTo(0.6);
      expect(light, surface).toBeCloseTo(0.6);
    }
  });

  it("paints the panes solid once the window's glass is off", () => {
    expect(surfaceAlpha(".sidebar-glass", "light", false)).toBe(1);
    expect(surfaceAlpha(".body-glass", "light", false)).toBe(1);
    expect(surfaceAlpha("html", "light", false)).toBe(1);
    // Turning off full-window transparency (`glass-body` removed) must make BOTH sidebar and body opaque.
    const html = document.documentElement;
    html.className = "has-native-glass theme-light";
    const body = document.createElement("body");
    body.innerHTML = `<div id="root"><div class="sidebar-glass"></div><div class="body-glass"></div></div>`;
    html.replaceChild(body, document.body);
    expect(alpha(background(".sidebar-glass"))).toBe(1);
    expect(alpha(background(".body-glass"))).toBe(1);
  });

  it("gives popovers the same glass in light as in dark (the owner, 2026-10-25)", () => {
    const dark = surfaceAlpha(".popover-backdrop", "dark");
    expect(dark).toBeLessThan(1);
    expect(surfaceAlpha(".popover-backdrop", "light")).toBe(dark);
  });

  // The owner, 2026-10-26: "make the input box a bit transparent". The light
  // theme painted it solid; the dark one blurred the see-through window into a
  // solid grey layer.
  // The owner, 2026-10-27: "the dark input box has transparency ... why keep
  // both UIs different". The light theme repainted the box with the page
  // colour at 72% (and its /btw outline solid), where dark keeps the box's own
  // faint tint (`Composer.tsx`, bg-content/[0.04]). So no light-only rule may
  // paint either: both themes draw the same box.
  it("draws the chat box the same in both themes", () => {
    const composer = readFileSync(resolve(ROOT, "src/features/sessions/ui/Composer.tsx"), "utf8");
    const box = composer.slice(composer.indexOf("data-composer-box"), composer.indexOf("data-composer-box") + 600);
    const borderClassFn = /function composerBoxBorderClass[\s\S]*?\n\}/.exec(composer)?.[0] ?? "";
    expect(box).not.toContain("backdrop-blur");
    expect(box).toContain("composerBoxBorderClass(");
    expect(borderClassFn).not.toContain("backdrop-blur");
    expect(borderClassFn).toContain("bg-content/[0.04]");
    const lightOnly = rules.filter(
      (rule) =>
        rule.selectors.some(
          (selector) =>
            selector.includes("theme-light") &&
            (selector.includes("[data-composer-box]") || selector.includes(".btw-morph-frame")),
        ) && [...rule.declarations.keys()].some((property) => property.startsWith("background")),
    );
    expect(lightOnly.map((rule) => rule.selectors.join(", "))).toEqual([]);
    const frame = surfaceAlpha(".btw-morph-frame", "dark");
    expect(frame).toBeLessThan(1);
    expect(surfaceAlpha(".btw-morph-frame", "light")).toBe(frame);
  });

  it("scopes no glass rule to the dark theme alone", () => {
    const darkOnly = rules
      .flatMap((rule) => rule.selectors)
      .filter((selector) => selector.includes("has-native-glass") && selector.includes(":not(.theme-light)"));
    expect(darkOnly).toEqual([]);
  });
});
