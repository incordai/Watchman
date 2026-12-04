// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SIDEBAR_OPACITY_DEFAULT,
  THEME_DARK_LIGHTNESS_DEFAULT,
  THEME_HUE_DEFAULT,
  THEME_SATURATION_DEFAULT,
} from "../../features/settings/model/appearance";

// The desktop's colours are the reference for every client (the owner,
// 2026-10-29 for the phone, 2026-11-02 for the web client in both themes).
// The desktop's surfaces are its window glass seen through the app shell and
// each glass pane; the web client and the phone have no window glass, so
// `index.css` (`html.is-web-client`, --glass-composite) makes the base those
// layers as one colour. Worked out from the stylesheets as a
// browser would: the rules that match each element, by specificity and then
// source order (`index.css` first, then `phone.css`), under the values
// `initAppearance` (`appearance.ts`) sets inline on the page.

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const indexCss = read("src/styles/index.css");
const phoneCss = read("src/app/mobile/phone.css");
const shellTsx = read("src/app/workspace/WorkspaceShell.tsx");

type Rule = { selectors: string[]; body: string; order: number };

/** The flat rules of both stylesheets, in order; an at-rule's own prelude is never a selector. */
const RULES: Rule[] = [indexCss, phoneCss]
  .flatMap((css) =>
    [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
      selectors: match[1]!
        .trim()
        .split(/,(?![^(]*\))/)
        .map((part) => part.trim())
        .filter((part) => part && !part.startsWith("@")),
      body: match[2]!,
    })),
  )
  .map((rule, order) => ({ ...rule, order }));

/** [ids, classes, types], `:not(x)` counting as x. */
function specificity(selector: string): number[] {
  const text = selector.replace(/:not\(/g, " ").replace(/\)/g, " ");
  const ids = (text.match(/#[\w-]+/g) ?? []).length;
  const classes = (text.match(/\.[\w-]+|\[[^\]]*\]|:[\w-]+/g) ?? []).length;
  const types = (text.replace(/#[\w-]+|\.[\w-]+|\[[^\]]*\]|:[\w-]+/g, " ").match(/(^|\s)[a-z][\w-]*/g) ?? []).length;
  return [ids, classes, types];
}

/** Specificity first, then the later rule. */
function outranks(rank: number[], other: number[]): boolean {
  const at = rank.findIndex((n, k) => n !== other[k]);
  return at < 0 || rank[at]! > other[at]!;
}

/** The value of `property` declared in a rule body, whitespace folded. */
function declared(body: string, property: string): string | undefined {
  const escaped = property.replace(/[-]/g, "\\-");
  const value = new RegExp(`(?:^|;)\\s*${escaped}:\\s*([^;]+)`).exec(body)?.[1];
  return value?.replace(/\s+/g, " ").trim();
}

/** The winning value of `property` on `element` among the stylesheets' rules. */
function cascaded(element: Element, property: string): string | undefined {
  let best: { rank: number[]; value: string } | undefined;
  for (const rule of RULES) {
    const value = declared(rule.body, property);
    if (value === undefined) continue;
    for (const selector of rule.selectors) {
      let hit = false;
      try {
        hit = element.matches(selector);
      } catch {
        hit = false;
      }
      if (!hit) continue;
      const rank = [...specificity(selector), rule.order];
      if (!best || outranks(rank, best.rank)) best = { rank, value };
    }
  }
  return best?.value;
}

/** What `initAppearance` sets inline on the page at the default settings. */
const INLINE = new Map([
  ["--theme-hue", String(THEME_HUE_DEFAULT)],
  ["--theme-saturation", `${THEME_SATURATION_DEFAULT}%`],
  ["--theme-dark-lightness", `${THEME_DARK_LIGHTNESS_DEFAULT}%`],
  ["--sidebar-opacity", String(SIDEBAR_OPACITY_DEFAULT)],
]);

/**
 * `value` with every `var(--x)` replaced by the page's `--x`: inline first,
 * then the rules on html, then the theme's own declaration (`@theme`).
 */
function resolve(value: string): string {
  const html = document.documentElement;
  let out = value;
  for (let guard = 0; guard < 20 && out.includes("var("); guard++) {
    out = out.replace(/var\((--[\w-]+)\)/g, (_, name: string) => {
      const found =
        INLINE.get(name) ??
        cascaded(html, name) ??
        declared(/@theme\s*\{([^}]*)\}/.exec(indexCss)![1]!, name);
      if (found === undefined) throw new Error(`no value for ${name}`);
      return found;
    });
  }
  return out;
}

type Rgb = [number, number, number];
type Paint = { rgb: Rgb; alpha: number };

/** Splits on commas outside parentheses. */
function args(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")") depth--;
    else if (text[i] === "," && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  return [...parts, text.slice(start).trim()];
}

/** `calc(a * b)` or a plain number, percent signs dropped. */
function amount(text: string): number {
  return text
    .replace(/calc|%|\(|\)/g, " ")
    .split("*")
    .map((part) => Number(part.trim()))
    .reduce((product, n) => product * n, 1);
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [f(0), f(8), f(4)];
}

/** A colour value as sRGB 0-255 with its alpha: hsl(), rgb(), black, transparent, color-mix(in srgb). */
function paint(value: string): Paint {
  const text = value.trim();
  if (text === "transparent") return { rgb: [0, 0, 0], alpha: 0 };
  if (text === "black") return { rgb: [0, 0, 0], alpha: 1 };
  const call = /^([a-z-]+)\(([\s\S]*)\)$/.exec(text);
  if (!call) throw new Error(`unreadable colour ${text}`);
  const [, fn, inner] = call as unknown as [string, string, string];
  if (fn === "hsl") {
    // `hsl(h s l)` or `hsl(h s l / a)`, as the desktop's glass sidebar is.
    const [channels, slash] = inner.split("/");
    const [h, s, l] = channels!.trim().split(/\s+/).map((part) => Number.parseFloat(part));
    return { rgb: hslToRgb(h!, s! / 100, l! / 100), alpha: slash === undefined ? 1 : amount(slash) };
  }
  if (fn === "rgb") {
    const [r, g, b] = inner.trim().split(/[\s,]+/).map(Number);
    return { rgb: [r!, g!, b!], alpha: 1 };
  }
  if (fn === "color-mix") {
    const [space, first, second] = args(inner);
    expect(space).toBe("in srgb");
    const split = (part: string) => {
      const at = part.search(/\s(?:calc\(|[\d.]+%)[^()]*(?:\))?$/);
      return at < 0 ? { colour: part, share: undefined } : { colour: part.slice(0, at), share: amount(part.slice(at)) / 100 };
    };
    const a = split(first!);
    const b = split(second!);
    const p = a.share ?? (b.share === undefined ? 0.5 : 1 - b.share);
    const ca = paint(a.colour);
    const cb = paint(b.colour);
    // Premultiplied, as CSS mixes: a share of `transparent` thins the other colour.
    const alpha = ca.alpha * p + cb.alpha * (1 - p);
    const rgb = [0, 1, 2].map((k) =>
      alpha === 0 ? 0 : (ca.rgb[k]! * ca.alpha * p + cb.rgb[k]! * cb.alpha * (1 - p)) / alpha,
    ) as Rgb;
    return { rgb, alpha };
  }
  throw new Error(`unreadable colour ${text}`);
}

/** `top` laid over the opaque `under`. */
const over = (top: Paint, under: Rgb): Rgb => top.rgb.map((c, k) => c * top.alpha + under[k]! * (1 - top.alpha)) as Rgb;

function luminance([r, g, b]: Rgb): number {
  const linear = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** The page's elements as `App.tsx` and `PhoneFooter.tsx` draw them, under `html` with `classes`. */
function page(classes: string[]) {
  const html = document.documentElement;
  html.className = classes.join(" ");
  const body = document.createElement("body");
  body.innerHTML = `<div id="root"><div data-app-shell=""><aside class="sidebar-glass"></aside><div class="body-glass"></div><nav class="phone-footer phone-panel"></nav></div></div>`;
  html.replaceChild(body, document.body);
  return {
    html,
    body,
    root: body.querySelector("#root")!,
    sidebar: body.querySelector(".sidebar-glass")!,
    pane: body.querySelector(".body-glass")!,
    panel: body.querySelector(".phone-panel")!,
  };
}

/** The shell's own background class, with native glass and without (`WorkspaceShell.tsx` data-app-shell). */
const shellClass = /HAS_NATIVE_GLASS \? "(bg-background-base\/(\d+))" : "(bg-background-base)"/.exec(shellTsx)!;
const BASE = "var(--color-background-base)";

const THEMES = { dark: [] as string[], light: ["theme-light"] };

/**
 * What the desktop shows (the reference): the window glass, the shell over it
 * at its alpha, and the sidebar and main pane over that, under `theme`, with
 * main pane glass on or off.
 */
function desktopSurfaces(theme: string[], glassBody = true) {
  const { sidebar, pane } = page(["has-native-glass", ...(glassBody ? ["glass-body"] : []), ...theme]);
  const glass = paint(resolve("var(--window-glass)"));
  const shell = over({ rgb: paint(resolve(BASE)).rgb, alpha: Number(shellClass[2]) / 100 }, glass.rgb);
  return {
    sidebar: over(paint(resolve(cascaded(sidebar, "background")!)), shell),
    pane: over(paint(resolve(cascaded(pane, "background")!)), shell),
  };
}

/** The same surfaces in the web client, on its page (no window glass under it). */
function webSurfaces(theme: string[], glassBody = true) {
  const elements = page(["is-web-client", ...(glassBody ? ["glass-body"] : []), ...theme]);
  // The shell paints the base without native glass (a utility class).
  const pageColour = paint(resolve(BASE));
  expect(pageColour.alpha).toBeCloseTo(1, 5);
  return {
    sidebar: over(paint(resolve(cascaded(elements.sidebar, "background")!)), pageColour.rgb),
    pane: over(paint(resolve(cascaded(elements.pane, "background")!)), pageColour.rgb),
    page: pageColour.rgb,
  };
}

const sameColour = (shown: Rgb, reference: Rgb, name: string) =>
  shown.forEach((channel, k) => expect(channel, `${name} channel ${k}`).toBeCloseTo(reference[k]!, 1));

describe("the web client's colours follow the desktop's", () => {
  it("draws the shell at the alpha the shared tokens say", () => {
    expect(resolve("var(--window-shell-alpha)")).toBe(`${shellClass[2]}%`);
  });

  for (const [name, theme] of Object.entries(THEMES)) {
    it(`shows the desktop's sidebar, main pane and page, ${name} theme`, () => {
      const desktop = desktopSurfaces(theme);
      const web = webSurfaces(theme);
      sameColour(web.sidebar, desktop.sidebar, "sidebar");
      sameColour(web.pane, desktop.pane, "main pane");
      // The page between the panes is the same colour, so nothing shows a seam.
      sameColour(web.page, desktop.pane, "page");
    });

    it(`with main pane glass off, shows the desktop's plain main pane, ${name} theme`, () => {
      sameColour(webSurfaces(theme, false).pane, desktopSurfaces(theme, false).pane, "main pane");
    });
  }

  it("is the desktop's grey at the default settings, not the darker no-glass shade", () => {
    const sidebar = webSurfaces([]).sidebar.map(Math.round);
    // Desktop: rgb(23) at 0.6 over the shell (rgb(23) at 40% over the rgb(64) glass).
    expect(sidebar).toEqual([33, 33, 33]);
  });
});

/** The colour each layer of the phone's page shows, from the html down. */
function phoneLayers(classes: string[]) {
  const desktop = desktopSurfaces(classes.includes("theme-light") ? ["theme-light"] : []).pane;
  const elements = page(["is-web-client", ...classes]);
  const layers = {
    html: cascaded(elements.html, "background")!,
    body: cascaded(elements.body, "background")!,
    root: cascaded(elements.root, "background")!,
    // A utility class, so it reads the base like the page does.
    shell: BASE,
  };
  const shown = Object.fromEntries(Object.entries(layers).map(([name, value]) => [name, paint(resolve(value))]));
  const pageColour = shown.shell!.rgb;
  const panel = over(paint(resolve(cascaded(elements.panel, "background")!)), pageColour);
  return { desktop, shown, pageColour, panel };
}

describe("the phone's base colour in the dark theme", () => {
  it("is the desktop's grey, on the page, the shell and the panels", () => {
    // The shell paints the base without native glass, which a phone never has.
    expect(shellClass[3]).toBe("bg-background-base");
    const { desktop, shown, pageColour, panel } = phoneLayers(["is-phone"]);
    for (const [name, colour] of Object.entries(shown)) {
      expect(colour.alpha, `${name} is solid`).toBeCloseTo(1, 5);
      sameColour(colour.rgb, desktop, name);
    }
    // A panel is the base over the page: the same grey.
    sameColour(panel, desktop, "panel");
    // Lighter than the theme's own base, which is what the phone showed (#171717).
    const themeBase = paint(resolve("hsl(var(--theme-hue) var(--theme-saturation) var(--theme-dark-lightness))"));
    expect(pageColour[0]).toBeGreaterThan(themeBase.rgb[0] + 5);
  });

  it("keeps the text on it at WCAG AA, full and dim", () => {
    const { panel } = phoneLayers(["is-phone"]);
    const content = paint(resolve("var(--color-content)")).rgb;
    const dimInk = Number(/--phone-dim-ink:\s*([\d.]+)%/.exec(phoneCss)![1]) / 100;
    expect(contrast(content, panel), "full text").toBeGreaterThanOrEqual(7);
    expect(contrast(over({ rgb: content, alpha: dimInk }, panel), panel), "dim ink").toBeGreaterThanOrEqual(4.5);
  });

  it("is the desktop's light pane in the light theme", () => {
    const { desktop, shown } = phoneLayers(["is-phone", "theme-light"]);
    expect(desktop[0]).toBeGreaterThan(240);
    for (const [name, colour] of Object.entries(shown)) {
      expect(colour.alpha, name).toBeCloseTo(1, 5);
      sameColour(colour.rgb, desktop, name);
    }
  });
});
