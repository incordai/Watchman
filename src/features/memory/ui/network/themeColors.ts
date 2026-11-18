// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Watchman's theme colours as a canvas can use them. A canvas takes no CSS
 * variables, and the theme's variables are `hsl(var(...))` expressions, so each
 * is resolved through a probe element into the `rgb()` the browser computed.
 * Read again whenever the colour scheme changes.
 */
export interface CanvasTheme {
  accent: string;
  live: string;
  warn: string;
  /** Text and line colour of the current scheme, as "r, g, b" for rgba(). */
  inkRgb: string;
  /** The page background, as "r, g, b". */
  baseRgb: string;
}

function resolve(expression: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const probe = document.createElement("span");
  probe.style.color = expression;
  probe.style.display = "none";
  document.body.appendChild(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return value || fallback;
}

/** "rgb(1, 2, 3)" / "rgba(1, 2, 3, 0.5)" → "1, 2, 3". */
function channels(rgb: string, fallback: string): string {
  const match = rgb.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/);
  return match ? `${match[1]}, ${match[2]}, ${match[3]}` : fallback;
}

export function readCanvasTheme(): CanvasTheme {
  return {
    accent: resolve("var(--color-accent)", "rgb(69, 151, 245)"),
    live: resolve("var(--color-emerald-500, #10b981)", "rgb(16, 185, 129)"),
    warn: resolve("var(--color-amber-500, #f59e0b)", "rgb(245, 158, 11)"),
    inkRgb: channels(resolve("var(--color-content)", ""), "230, 230, 230"),
    baseRgb: channels(resolve("var(--color-background-base)", ""), "9, 9, 9"),
  };
}
