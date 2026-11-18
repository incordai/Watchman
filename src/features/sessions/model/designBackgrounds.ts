// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { CSSProperties } from "react";
import { engineJson } from "../../memory/model/memoryEngine";

/*
 * The shaded page backgrounds a question card's `gallery: backgrounds` option shows (the owner, 2026-11-18: the
 * colours with shades, never one flat colour, every one of their set in a scroll). The memory engine holds them
 * (`GET /v1/design/backgrounds`, engine `cli/design_kit/backgrounds.toml`), the same list `inmem design backgrounds`
 * gives the agent, so the id the owner picks is one the agent and the design lint know. Read by
 * `ui/useDesignBackgrounds.ts` for `ui/BackgroundGallery.tsx`; the picks travel in the answer through
 * `userQuestion.ts` (`galleryKey`, `selectedAnswerLabels`).
 */

export type BackgroundMode = "light" | "dark";

export type PageBackground = {
  id: string;
  name: string;
  mode: BackgroundMode;
  /** The page colour under the layers. */
  base?: string;
  /** Each CSS property and its value, in order. */
  style: [string, string][];
};

/** The owner's pick of one background for each theme. */
export type BackgroundPicks = Partial<Record<BackgroundMode, string>>;

/** The properties a background may set: layers, their size, place and repeat, a mask and a blur. Nothing else. */
const PROPERTIES = new Set([
  "background",
  "background-color",
  "background-image",
  "background-size",
  "background-position",
  "background-repeat",
  "mask-image",
  "-webkit-mask-image",
  "filter",
]);
/** What a value may be spelt with: no `;`, `{`, quote or escape, so it cannot leave its declaration. */
const VALUE_CHARS = /^[a-zA-Z0-9#%.,()\s/+*-]+$/;
const MAX_VALUE = 600;
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const ID = /^[a-z0-9-]{1,64}$/;

function safeValue(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_VALUE &&
    VALUE_CHARS.test(value) &&
    !/url\s*\(|expression|\/\*/i.test(value)
  );
}

/** One background from the engine's answer, when every part of it is safe to draw; null otherwise. */
function backgroundOf(value: unknown): PageBackground | null {
  const rec = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const { id, name, mode, base, style } = rec;
  if (typeof id !== "string" || !ID.test(id) || typeof name !== "string" || !name.trim()) return null;
  if (mode !== "light" && mode !== "dark") return null;
  if (base !== undefined && base !== null && !(typeof base === "string" && HEX.test(base))) return null;
  if (!Array.isArray(style) || style.length === 0) return null;
  const pairs: [string, string][] = [];
  for (const pair of style) {
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    const [property, css] = pair as unknown[];
    if (typeof property !== "string" || !PROPERTIES.has(property) || !safeValue(css)) return null;
    pairs.push([property, css]);
  }
  return { id, name: name.trim(), mode, ...(typeof base === "string" ? { base } : {}), style: pairs };
}

/** The backgrounds of the engine's answer (`{backgrounds: [...]}`), the safe ones only, in its order. */
export function backgroundsOf(answer: unknown): PageBackground[] {
  const list = answer && typeof answer === "object" ? (answer as Record<string, unknown>).backgrounds : undefined;
  return Array.isArray(list) ? list.map(backgroundOf).filter((bg): bg is PageBackground => bg !== null) : [];
}

/** `-webkit-mask-image` → `WebkitMaskImage`, `background-size` → `backgroundSize`. */
const camel = (property: string) =>
  property.replace(/^-webkit-/, "Webkit-").replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

/** The background as a React style: its base colour, then each property in order. */
export function styleOf(background: PageBackground): CSSProperties {
  const style: Record<string, string> = background.base ? { backgroundColor: background.base } : {};
  for (const [property, value] of background.style) style[camel(property)] = value;
  return style as CSSProperties;
}

/** The picks as the answer's words, the very lines DESIGN.md holds (engine `design_lint.rs`). */
export function picksText(picks: BackgroundPicks): string {
  return (["light", "dark"] as const)
    .filter((mode) => picks[mode])
    .map((mode) => `page-background-${mode}: ${picks[mode]}`)
    .join(", ");
}

/** The picks back from their words (`picksText`); a part that is not one is left out. */
export function picksOf(text: string): BackgroundPicks {
  const picks: BackgroundPicks = {};
  for (const match of text.matchAll(/page-background-(light|dark):\s*([a-z0-9-]+)/g)) {
    picks[match[1] as BackgroundMode] = match[2];
  }
  return picks;
}

let asked: Promise<PageBackground[]> | null = null;

/** The engine's backgrounds, asked once for this window's run; empty when the engine cannot say (asked again then). */
export function fetchBackgrounds(ask: typeof engineJson = engineJson): Promise<PageBackground[]> {
  if (!asked) {
    const answer = ask("/v1/design/backgrounds").then(backgroundsOf, () => []);
    void answer.then((list) => {
      if (list.length === 0) asked = null;
    });
    asked = answer;
  }
  return asked;
}
