// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Options an agent shows rather than names (the owner, 2026-11-14: "design choices should be
 * visual: a colour chart popup, header look, footer look, hero look"). An option may carry, besides
 * its label and description:
 *
 *   swatches      a row of colour chips, hex values (a palette); `darkSwatches` is its dark theme
 *   preview       the path of an image the agent made (a screenshot of a rendered mock from the
 *                 Watchman browser, saved as a file): shown on the card, and opened larger
 *   css           a CSS background (gradient or pattern) drawn as the card's picture
 *   tag           a small category label ("Decorative", "Header")
 *   palette       the memory engine's colour set from one brand colour or a mood (`#1d4ed8`,
 *                 `calm`): the card shows that set's swatches, light over dark, fetched from the
 *                 engine (`designPalette.ts`), so they are the very colours `inmem design palette`
 *                 writes into DESIGN.md (the owner, 2026-11-15)
 *   gallery       `backgrounds`: the option is a gallery of the engine's shaded page backgrounds,
 *                 every one in a row per theme that scrolls (`ui/BackgroundGallery.tsx`,
 *                 `designBackgrounds.ts`); the owner picks one light and one dark, and the answer
 *                 carries both ids (the owner, 2026-11-18)
 *
 * A question tool whose options are only a label and a description (Claude Code's AskUserQuestion,
 * the others') carries them as lines at the end of the description, which Watchman takes out
 * before it shows the text:
 *
 *   swatches: #0b1020 #1d4ed8 #93c5fd #f8fafc
 *   dark: #f8fafc #93c5fd #1d4ed8 #0b1020
 *   preview: /Users/me/project/.watchman/previews/header-2.png
 *   css: radial-gradient(circle at 30% 30%, #fde68a, #f59e0b)
 *   tag: Decorative
 *   palette: calm
 *
 * A harness that passes the option as an object may use the same names as its fields
 * (`swatches: string[]`, `darkSwatches` or `dark`, `preview`, `css`, `tag`, `palette`). Everything
 * here is untrusted text from an agent: colours must be hex, a preview a path to an image, the CSS a
 * background of gradients and colours only, and a palette a hex colour or a one-word mood.
 */

export type OptionVisual = {
  tag?: string;
  swatches?: string[];
  darkSwatches?: string[];
  preview?: string;
  css?: string;
  palette?: string;
  gallery?: Gallery;
};

/** The galleries an option can be: today the engine's page backgrounds. */
export type Gallery = "backgrounds";

/** A gallery's name, when it is one Watchman draws; undefined otherwise. */
export function galleryName(value: unknown): Gallery | undefined {
  return typeof value === "string" && value.trim().toLowerCase() === "backgrounds" ? "backgrounds" : undefined;
}

const MAX_SWATCHES = 12;
const MAX_TAG = 24;
const MAX_CSS = 400;

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const IMAGE_PATH = /^(?:\/|[A-Za-z]:[\\/]).+\.(?:png|jpe?g|webp|gif)$/i;
/** What a background may be spelt with: no `url(`, no `;`, no `{`, no escapes. */
const CSS_CHARS = /^[a-zA-Z0-9#%.,()\s/+*-]+$/;
const CSS_LAYER = /(?:linear|radial|conic|repeating-linear|repeating-radial|repeating-conic)-gradient\(/i;
const CSS_COLOUR = /^(?:#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9a-z\s.,%/+-]+\))$/i;

const DIRECTIVE = /^\s*(swatches|dark|preview|css|tag|palette|gallery)\s*:\s*(.+?)\s*$/i;
/** A mood's name as the engine lists them (`design_palette.rs` MOODS): one word. */
const MOOD = /^[a-z]{2,16}$/;

/** A palette's seed: a hex colour, or a mood's one-word name, in lower case; undefined otherwise. */
export function paletteSeed(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const seed = value.trim().toLowerCase();
  return HEX.test(seed) || MOOD.test(seed) ? seed : undefined;
}

/** The hex colours in `value` (a list or a string of them), valid ones only, at most a dozen. */
export function hexColours(value: unknown): string[] {
  const parts = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[\s,;]+/) : [];
  return parts
    .filter((part): part is string => typeof part === "string" && HEX.test(part.trim()))
    .map((part) => part.trim().toLowerCase())
    .slice(0, MAX_SWATCHES);
}

/** An image's path as the agent gave it, when it is an absolute path to a picture, else nothing. */
export function previewPath(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const path = value.trim();
  return IMAGE_PATH.test(path) && !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path) ? path : undefined;
}

/**
 * `css` as a background that can be put in a style attribute: gradients or a colour, nothing that
 * fetches or breaks out of the declaration; undefined otherwise.
 */
export function safeBackground(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const css = value.trim().replace(/^background\s*:\s*/i, "").replace(/;+$/, "").trim();
  if (!css || css.length > MAX_CSS || !CSS_CHARS.test(css)) return undefined;
  if (/url\s*\(|expression|@|\\|\/\*/i.test(css)) return undefined;
  return CSS_LAYER.test(css) || CSS_COLOUR.test(css) ? css : undefined;
}

const tagText = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, MAX_TAG) : undefined;

function withValues(visual: OptionVisual): OptionVisual {
  const entries = Object.entries(visual).filter(([, value]) => (Array.isArray(value) ? value.length > 0 : Boolean(value)));
  return Object.fromEntries(entries) as OptionVisual;
}

/** The visual an option object carries in its own fields. */
export function visualFromFields(rec: Record<string, unknown>): OptionVisual {
  return withValues({
    tag: tagText(rec.tag),
    swatches: hexColours(rec.swatches),
    darkSwatches: hexColours(rec.darkSwatches ?? rec.dark),
    preview: previewPath(rec.preview),
    css: safeBackground(rec.css),
    palette: paletteSeed(rec.palette),
    gallery: galleryName(rec.gallery),
  });
}

/**
 * A description without its visual lines, and the visual they gave. The text before them stays the
 * description; a line that is not one of the names above stays in it.
 */
export function splitVisualLines(description: string): { description: string; visual: OptionVisual } {
  const kept: string[] = [];
  const found: Record<string, string> = {};
  for (const line of description.split("\n")) {
    const match = DIRECTIVE.exec(line);
    if (match) found[match[1]!.toLowerCase()] = match[2]!;
    else kept.push(line);
  }
  return {
    description: kept.join("\n").trim(),
    visual: withValues({
      tag: tagText(found.tag),
      swatches: hexColours(found.swatches),
      darkSwatches: hexColours(found.dark),
      preview: previewPath(found.preview),
      css: safeBackground(found.css),
      palette: paletteSeed(found.palette),
      gallery: galleryName(found.gallery),
    }),
  };
}

/** A " | " that starts a visual line inside a one-line option. */
const PIPE_BEFORE_VISUAL = / \| (?=\s*(?:swatches|dark|preview|css|tag|palette)\s*:)/gi;

/**
 * An option given as one string (Codex's async questions): its label and the lines after it. The
 * first line is the label; a newline, or a " | " followed by a visual line, starts the next. Any
 * other " | " stays in the label. The engine splits an agent's option strings by the same rule for
 * its owner cards (Inmem 238b5fa; `questionVisuals.test.ts` runs its cases through both).
 */
export function splitOptionText(text: string): { label: string; rest: string } {
  const [first = "", ...rest] = text.trim().replace(PIPE_BEFORE_VISUAL, "\n").split("\n");
  return { label: first.trim(), rest: rest.join("\n").trim() };
}

/**
 * The CSS colour names (CSS Color Module Level 4), fixed here: a name is looked up, never evaluated.
 */
const NAMED_COLOURS: Readonly<Record<string, string>> = {
  aliceblue: "#f0f8ff", antiquewhite: "#faebd7", aqua: "#00ffff", aquamarine: "#7fffd4", azure: "#f0ffff",
  beige: "#f5f5dc", bisque: "#ffe4c4", black: "#000000", blanchedalmond: "#ffebcd", blue: "#0000ff",
  blueviolet: "#8a2be2", brown: "#a52a2a", burlywood: "#deb887", cadetblue: "#5f9ea0", chartreuse: "#7fff00",
  chocolate: "#d2691e", coral: "#ff7f50", cornflowerblue: "#6495ed", cornsilk: "#fff8dc", crimson: "#dc143c",
  cyan: "#00ffff", darkblue: "#00008b", darkcyan: "#008b8b", darkgoldenrod: "#b8860b", darkgray: "#a9a9a9",
  darkgreen: "#006400", darkgrey: "#a9a9a9", darkkhaki: "#bdb76b", darkmagenta: "#8b008b",
  darkolivegreen: "#556b2f", darkorange: "#ff8c00", darkorchid: "#9932cc", darkred: "#8b0000",
  darksalmon: "#e9967a", darkseagreen: "#8fbc8f", darkslateblue: "#483d8b", darkslategray: "#2f4f4f",
  darkslategrey: "#2f4f4f", darkturquoise: "#00ced1", darkviolet: "#9400d3", deeppink: "#ff1493",
  deepskyblue: "#00bfff", dimgray: "#696969", dimgrey: "#696969", dodgerblue: "#1e90ff", firebrick: "#b22222",
  floralwhite: "#fffaf0", forestgreen: "#228b22", fuchsia: "#ff00ff", gainsboro: "#dcdcdc",
  ghostwhite: "#f8f8ff", gold: "#ffd700", goldenrod: "#daa520", gray: "#808080", green: "#008000",
  greenyellow: "#adff2f", grey: "#808080", honeydew: "#f0fff0", hotpink: "#ff69b4", indianred: "#cd5c5c",
  indigo: "#4b0082", ivory: "#fffff0", khaki: "#f0e68c", lavender: "#e6e6fa", lavenderblush: "#fff0f5",
  lawngreen: "#7cfc00", lemonchiffon: "#fffacd", lightblue: "#add8e6", lightcoral: "#f08080",
  lightcyan: "#e0ffff", lightgoldenrodyellow: "#fafad2", lightgray: "#d3d3d3", lightgreen: "#90ee90",
  lightgrey: "#d3d3d3", lightpink: "#ffb6c1", lightsalmon: "#ffa07a", lightseagreen: "#20b2aa",
  lightskyblue: "#87cefa", lightslategray: "#778899", lightslategrey: "#778899", lightsteelblue: "#b0c4de",
  lightyellow: "#ffffe0", lime: "#00ff00", limegreen: "#32cd32", linen: "#faf0e6", magenta: "#ff00ff",
  maroon: "#800000", mediumaquamarine: "#66cdaa", mediumblue: "#0000cd", mediumorchid: "#ba55d3",
  mediumpurple: "#9370db", mediumseagreen: "#3cb371", mediumslateblue: "#7b68ee",
  mediumspringgreen: "#00fa9a", mediumturquoise: "#48d1cc", mediumvioletred: "#c71585",
  midnightblue: "#191970", mintcream: "#f5fffa", mistyrose: "#ffe4e1", moccasin: "#ffe4b5",
  navajowhite: "#ffdead", navy: "#000080", oldlace: "#fdf5e6", olive: "#808000", olivedrab: "#6b8e23",
  orange: "#ffa500", orangered: "#ff4500", orchid: "#da70d6", palegoldenrod: "#eee8aa", palegreen: "#98fb98",
  paleturquoise: "#afeeee", palevioletred: "#db7093", papayawhip: "#ffefd5", peachpuff: "#ffdab9",
  peru: "#cd853f", pink: "#ffc0cb", plum: "#dda0dd", powderblue: "#b0e0e6", purple: "#800080",
  rebeccapurple: "#663399", red: "#ff0000", rosybrown: "#bc8f8f", royalblue: "#4169e1",
  saddlebrown: "#8b4513", salmon: "#fa8072", sandybrown: "#f4a460", seagreen: "#2e8b57", seashell: "#fff5ee",
  sienna: "#a0522d", silver: "#c0c0c0", skyblue: "#87ceeb", slateblue: "#6a5acd", slategray: "#708090",
  slategrey: "#708090", snow: "#fffafa", springgreen: "#00ff7f", steelblue: "#4682b4", tan: "#d2b48c",
  teal: "#008080", thistle: "#d8bfd8", tomato: "#ff6347", turquoise: "#40e0d0", violet: "#ee82ee",
  wheat: "#f5deb3", white: "#ffffff", whitesmoke: "#f5f5f5", yellow: "#ffff00", yellowgreen: "#9acd32",
};

/** The colour a label names, as hex: a hex colour, or a CSS colour name in any case and spacing ("Light Blue"). */
export function colourOfName(label: string): string | undefined {
  const text = label.trim();
  if (HEX.test(text)) return text.toLowerCase();
  const key = text.toLowerCase().replace(/[\s_-]+/g, "");
  return Object.prototype.hasOwnProperty.call(NAMED_COLOURS, key) ? NAMED_COLOURS[key] : undefined;
}

/**
 * How an option looks: its own fields (`visualFromFields`), else the visual lines at the end of its
 * description (`splitVisualLines`), else, when neither draws it, a single swatch of the colour its
 * label names. The description comes back without its visual lines. Used for every question's
 * options (`userQuestion.ts`) and the engine's owner cards (`ownerConsole.ts`).
 */
export function optionLook(
  label: string,
  description: string,
  fields: Record<string, unknown> = {},
): { description: string; visual: OptionVisual } {
  const said = splitVisualLines(description);
  const visual = { ...said.visual, ...visualFromFields(fields) };
  const colour = hasVisual(visual) || visual.gallery ? undefined : colourOfName(label);
  return {
    description: said.description,
    visual: colour ? { ...visual, swatches: [colour] } : visual,
  };
}

/** Whether an option is drawn rather than only named (a background that is not safe draws nothing). */
export function hasVisual(option: OptionVisual): boolean {
  return Boolean(
    option.swatches?.length || option.darkSwatches?.length || option.preview || safeBackground(option.css) || option.palette,
  );
}
