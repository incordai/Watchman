// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { SendLight } from "../model/sendLight";

/**
 * The send light (model/sendLight.ts) as the colour of a voice button's ICON (the owner,
 * 2026-11-17: "I asked for the colour of the icon", not a box around it): given to the mic glyph
 * and the hands-free waves, whose strokes are `currentColor`, as the listening colour already is.
 * The app's green (its sage emerald) when a spoken send works now, its red while the AI speaks or
 * a send word waits; "" when off, so the icon keeps its own colour. Each theme has its shade.
 */
export function sendLightIconClass(light: SendLight): string {
  if (light === "off") return "";
  return light === "ready" ? "text-emerald-600 dark:text-emerald-500" : "text-red-600 dark:text-red-500";
}

/**
 * The small red dot on a voice icon's corner while a send word waits to go ("queued"); nothing
 * otherwise. Placed in its button, which must be positioned, so the button's size and layout stay.
 */
export function SendQueuedDot({ light }: { light: SendLight }) {
  if (light !== "queued") return null;
  return (
    <span
      aria-hidden
      data-send-queued=""
      className="pointer-events-none absolute top-0.5 right-0.5 size-2 rounded-full bg-red-600 dark:bg-red-500"
    />
  );
}
