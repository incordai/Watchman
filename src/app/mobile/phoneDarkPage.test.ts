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

// The phone's base colour in the dark theme (the owner, 2026-10-29: the phone
// was pure black where the desktop is grey, "it should match the desktop
// colour"). The desktop's grey is its window glass seen through the app shell
// and the main pane; the phone has no window glass, so `phone.css` makes the
// base those layers as one colour. Worked out from the stylesheets as a
// browser would: the rules that match each element, by specificity and then
// source order (`index.css` first, then `phone.css`), under the values
// `initAppearance` (`appearance.ts`) sets inline on the page.

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const indexCss = read("src/styles/index.css");
const phoneCss = read("src/app/mobile/phone.css");
const appTsx = read("src/app/App.tsx");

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
    const [h, s, l] = inner.trim().split(/\s+/).map((part) => Number.parseFloat(part));
    return { rgb: hslToRgb(h!, s! / 100, l! / 100), alpha: 1 };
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
  body.innerHTML = `<div id="root"><div data-app-shell=""><div class="body-glass"></div><nav class="phone-footer phone-panel"></nav></div></div>`;
  html.replaceChild(body, document.body);
  return {
    html,
    body,
    root: body.querySelector("#root")!,
    pane: body.querySelector(".body-glass")!,
    panel: body.querySelector(".phone-panel")!,
  };
}

/** The shell's own background class, with native glass and without (`App.tsx` data-app-shell). */
const shellClass = /HAS_NATIVE_GLASS \? "(bg-background-base\/(\d+))" : "(bg-background-base)"/.exec(appTsx)!;
const BASE = "var(--color-background-base)";

/** What the desktop shows in its main pane, dark theme: the window glass, the shell over it, the pane over that. */
function desktopPane(): Rgb {
  const { pane } = page(["has-native-glass", "glass-body"]);
  const glass = paint(resolve("var(--phone-window-glass)"));
  const shell = over({ rgb: paint(resolve(BASE)).rgb, alpha: Number(shellClass[2]) / 100 }, glass.rgb);
  return over(paint(resolve(cascaded(pane, "background")!)), shell);
}

/** The colour each layer of the phone's page shows, from the html down. */
function phoneLayers(classes: string[]) {
  const desktop = classes.includes("theme-light") ? null : desktopPane();
  const elements = page(classes);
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
      colour.rgb.forEach((channel, k) => expect(channel, `${name} channel ${k}`).toBeCloseTo(desktop![k]!, 1));
    }
    // A panel is the base over the page: the same grey.
    panel.forEach((channel, k) => expect(channel, `panel channel ${k}`).toBeCloseTo(desktop![k]!, 1));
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

  it("leaves the light theme's base as it was", () => {
    const { shown } = phoneLayers(["is-phone", "theme-light"]);
    const lightBase = paint(resolve("hsl(var(--theme-hue) var(--theme-saturation) var(--background-lightness))"));
    expect(lightBase.rgb[0]).toBeGreaterThan(240);
    for (const [name, colour] of Object.entries(shown)) {
      expect(colour.alpha, name).toBe(1);
      colour.rgb.forEach((channel, k) => expect(channel, `${name} channel ${k}`).toBeCloseTo(lightBase.rgb[k]!, 5));
    }
  });
});
