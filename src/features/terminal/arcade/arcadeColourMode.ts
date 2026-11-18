// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { arcadePalette, type Rgb } from "./arcadePalette";

/*
 * How the grid games are coloured, the owner's choice from the game's top bar
 * (`ui/TerminalGridBackground.tsx`), the same for every game and remembered on
 * this machine:
 *   - "colour": from the owner's accent (Appearance), as `arcadePalette.ts` derives it;
 *   - "mono": black and white, every piece in the text colour;
 *   - "pick": from one colour the owner picks, its other shades derived the same way.
 */

export const ARCADE_COLOUR_MODES = ["colour", "mono", "pick"] as const;
export type ArcadeColourMode = (typeof ARCADE_COLOUR_MODES)[number];

export type ArcadeColours = {
  mode: ArcadeColourMode;
  /** The picked colour as "#rrggbb"; used by "pick", kept while another mode is on. */
  picked: string;
};

const STORAGE_KEY = "watchman.arcadeColours";
/**
 * What "pick" starts from before the owner has picked anything: no colour is
 * chosen yet, so the colour input opens on the accent the games already use.
 */
const NO_PICK = "";

export const DEFAULT_ARCADE_COLOURS: ArcadeColours = { mode: "colour", picked: NO_PICK };

const isMode = (value: unknown): value is ArcadeColourMode =>
  typeof value === "string" && (ARCADE_COLOUR_MODES as readonly string[]).includes(value);

/** "#rrggbb" as channels; null for anything else. */
export function hexRgb(hex: string): Rgb | null {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!match) return null;
  return [parseInt(match[1]!, 16), parseInt(match[2]!, 16), parseInt(match[3]!, 16)];
}

/** Channels as "#rrggbb", for the colour input. */
export function rgbHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

export function loadArcadeColours(): ArcadeColours {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_ARCADE_COLOURS;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      mode: isMode(parsed.mode) ? parsed.mode : DEFAULT_ARCADE_COLOURS.mode,
      picked: typeof parsed.picked === "string" && hexRgb(parsed.picked) ? parsed.picked : NO_PICK,
    };
  } catch {
    return DEFAULT_ARCADE_COLOURS;
  }
}

export function saveArcadeColours(colours: ArcadeColours): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(colours));
  } catch {
    // Private mode or a full quota: the choice lasts until the window closes.
  }
}

/**
 * The palette the games paint with under `colours` (see `arcadePalette`):
 * `accent` and `themeAccent` are the owner's and the theme's, as read from
 * the page. Black and white is the empty palette, which paints every slot in
 * the text colour; a pick not yet made falls back to the accent.
 */
export function paletteFor(colours: ArcadeColours, accent: Rgb | null, themeAccent: Rgb | null): string[] {
  if (colours.mode === "mono") return [];
  if (colours.mode === "pick") {
    const picked = hexRgb(colours.picked);
    if (picked) return arcadePalette(picked, null);
  }
  return arcadePalette(accent, themeAccent);
}
