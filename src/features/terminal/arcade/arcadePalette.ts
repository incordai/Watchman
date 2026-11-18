// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ARCADE_TINTS } from "./gridArcade";

/*
 * The grid games' colours, derived from the owner's accent so they follow the
 * Appearance choice instead of a fixed palette. Slot 1 is the accent itself;
 * the rest turn its hue evenly round the wheel at a lightness that reads on
 * both themes. An accent with no colour of its own (white, grey) cannot be
 * turned, so the theme's accent stands in for it.
 *
 * Read by `ui/TerminalGridBackground.tsx` (re-derived when the theme or the
 * accent changes); the games name slots, `ARCADE_TINTS` in `gridArcade.ts`.
 */

export type Rgb = readonly [number, number, number];

/** Below this saturation an accent reads as grey and has no hue to turn. */
const MIN_HUE_SATURATION = 0.18;
/** The palette's floor and ceiling, so every slot stays a colour and stays readable. */
const SATURATION_FLOOR = 0.55;
const LIGHTNESS_MIN = 0.5;
const LIGHTNESS_MAX = 0.7;

function toHsl([r, g, b]: Rgb): [number, number, number] {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === rn ? ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6 : max === gn ? ((bn - rn) / d + 2) / 6 : ((rn - gn) / d + 4) / 6;
  return [h * 360, s, l];
}

function toRgb(h: number, s: number, l: number): Rgb {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const [r1, g1, b1] =
    hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  const m = l - c / 2;
  return [Math.round((r1 + m) * 255), Math.round((g1 + m) * 255), Math.round((b1 + m) * 255)];
}

/**
 * `ARCADE_TINTS` colours as "r, g, b" strings, slot 1 first. `accent` is the
 * owner's choice, `themeAccent` the theme's own; null when it could not be
 * read, and with both null the games keep the text colour (an empty palette).
 */
export function arcadePalette(accent: Rgb | null, themeAccent: Rgb | null): string[] {
  const usable = [accent, themeAccent].find((c): c is Rgb => !!c && toHsl(c)[1] >= MIN_HUE_SATURATION);
  if (!usable) return [];
  const [h, s, l] = toHsl(usable);
  const sat = Math.max(s, SATURATION_FLOOR);
  const light = Math.min(LIGHTNESS_MAX, Math.max(LIGHTNESS_MIN, l));
  return Array.from({ length: ARCADE_TINTS }, (_, k) => {
    const rgb = k === 0 && usable === accent ? usable : toRgb(h + (k * 360) / ARCADE_TINTS, sat, light);
    return rgb.join(", ");
  });
}

/** The "r, g, b" a cell or sprite of `slot` is painted in; slot 0 or an unknown slot is the text colour. */
export function slotRgb(slot: number, palette: readonly string[], text: string): string {
  return (slot > 0 && palette[slot - 1]) || text;
}

/** Parses a computed CSS colour ("rgb(…)" / "rgba(…)") into channels; null for anything else. */
export function parseCssRgb(value: string): Rgb | null {
  const match = /^rgba?\(\s*(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)/.exec(value.trim());
  if (!match) return null;
  return [Math.round(Number(match[1])), Math.round(Number(match[2])), Math.round(Number(match[3]))];
}
