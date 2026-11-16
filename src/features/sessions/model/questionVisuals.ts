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
};

const MAX_SWATCHES = 12;
const MAX_TAG = 24;
const MAX_CSS = 400;

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const IMAGE_PATH = /^(?:\/|[A-Za-z]:[\\/]).+\.(?:png|jpe?g|webp|gif)$/i;
/** What a background may be spelt with: no `url(`, no `;`, no `{`, no escapes. */
const CSS_CHARS = /^[a-zA-Z0-9#%.,()\s/+*-]+$/;
const CSS_LAYER = /(?:linear|radial|conic|repeating-linear|repeating-radial|repeating-conic)-gradient\(/i;
const CSS_COLOUR = /^(?:#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9a-z\s.,%/+-]+\))$/i;

const DIRECTIVE = /^\s*(swatches|dark|preview|css|tag|palette)\s*:\s*(.+?)\s*$/i;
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
  });
}

/**
 * A description without its visual lines, and the visual they gave. The text before them stays the
 * description; a line that is not one of the five names stays in it.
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
    }),
  };
}

/** Whether an option is drawn rather than only named (a background that is not safe draws nothing). */
export function hasVisual(option: OptionVisual): boolean {
  return Boolean(
    option.swatches?.length || option.darkSwatches?.length || option.preview || safeBackground(option.css) || option.palette,
  );
}
