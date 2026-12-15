// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * INSTANT 0-MS LOCAL VOICE NAVIGATION GRAMMAR FOR INCU + UMA:
 *
 * Matches crisp desktop navigation commands locally in <1ms with ZERO LLM
 * tokens while rejecting complex task phrases ("type a reply to Anna",
 * "open settings and turn on dark mode") so those still go to the planner.
 *
 * Supported commands:
 *   - scroll up/down [N | a little | a lot | half a page | N pages]
 *   - page up / page down
 *   - again / once more / keep scrolling / a little more / another page (within 15s of last scroll)
 *   - next tab / previous tab
 *   - zoom in / zoom out
 *   - click / double click / right click [here|there|it]
 *   - press <key chord>
 *   - type "<literal text>" (or short unquoted non-task literal)
 */

import { normalizeAccentText } from "./accentNormalizer";

export interface InstantCommandPlan {
  kind: "scroll" | "repeat_scroll" | "press" | "click" | "type";
  tool: "scroll" | "key" | "click" | "type_text";
  arguments: Record<string, unknown>;
  spokenLabel: string;
}

interface LastScrollMemory {
  atMs: number;
  dx: number;
  dy: number;
}

const REPEAT_WINDOW_MS = 15_000;
const DEFAULT_SCROLL_STEPS = 4;
const PAGE_SCROLL_STEPS = 12;
const MAX_SCROLL_STEPS = 40;
const MAX_TYPE_CHARS = 240;

const POLITE_PREFIX_RE =
  /^(?:(?:please|hey\s+uma|uma|hey\s+watchman|watchman|can\s+you|could\s+you|just)\s*,?\s*)+/i;
const POLITE_SUFFIX_RE = /,?\s*please[.!]*$/i;

const TASKY_RE =
  /\b(and|then|in|into|on|onto|to|with|for|from|at|about|after|before|until|so|that|which|if)\b|[,;:!?]/i;
const ARTICLE_START_RE = /^(a|an|the|my|some|this|that|new)\b/i;

const SCROLL_RE =
  /^scroll\s+(up|down)(?:\s+(?:by\s+)?(\d{1,2})(?:\s+(?:times|notches|steps|lines))?|\s+(a\s+(?:little\s+)?bit|a\s+little|a\s+lot|more))?$/i;
const PAGE_SCROLL_RE =
  /^(?:scroll|go|move)\s+(up|down)\s+(?:by\s+)?(?:(half)\s+(?:a\s+|of\s+a\s+)?|(a|one|two|three|four|five|\d{1,2})\s+(?:full\s+|whole\s+|entire\s+)?)(?:page|screen)s?$/i;
const PAGE_KEY_RE = /^page\s+(up|down)$/i;
const ANOTHER_PAGE_RE =
  /^(?:another|one\s+more|next)\s+(?:full\s+)?(?:page|screen)$|^another(?:\s+one)?$/i;
const TAB_RE = /^(?:(?:go|switch)\s+to\s+)?(?:the\s+)?(next|previous|prev)\s+tab$/i;
const ZOOM_RE = /^zoom\s+(in|out)$/i;
const CLICK_RE =
  /^(double[\s-]?click|right[\s-]?click|click)(?:\s+(?:here|there|it|that))?$/i;
const REPEAT_RE =
  /^(?:(again|once\s+more|one\s+more\s+time|keep\s+going|keep\s+scrolling|scroll\s+more|more)|((?:a\s+)?(?:little|tiny|bit|wee)(?:\s+bit)?\s+more))$/i;

const NUM_WORDS: Record<string, number> = {
  a: 1,
  one: 1,
  "1": 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
};

const VALID_KEYS = new Set([
  "cmd",
  "command",
  "meta",
  "control",
  "ctrl",
  "option",
  "alt",
  "shift",
  "return",
  "enter",
  "tab",
  "space",
  "escape",
  "esc",
  "delete",
  "backspace",
  "up",
  "down",
  "left",
  "right",
  "home",
  "end",
  "pageup",
  "pagedown",
  "=",
  "-",
  "+",
  "[",
  "]",
  "/",
  ".",
  ",",
]);

let lastScroll: LastScrollMemory | null = null;

export function resetInstantCommandMemory(): void {
  lastScroll = null;
}

export function recordInstantScroll(dx: number, dy: number, nowMs = Date.now()): void {
  lastScroll = { atMs: nowMs, dx, dy };
}

function cleanPhrase(raw: string): string {
  const norm = normalizeAccentText(raw).trim().replace(/[’‘]/g, "'");
  return norm
    .replace(POLITE_PREFIX_RE, "")
    .replace(POLITE_SUFFIX_RE, "")
    .replace(/[.!]+$/, "")
    .trim();
}

function unquote(s: string): string | null {
  const t = s.trim();
  if (t.length >= 2 && ((t[0] === '"' && t[t.length - 1] === '"') || (t[0] === "'" && t[t.length - 1] === "'"))) {
    return t.slice(1, -1);
  }
  if (t.length >= 2 && t[0] === "“" && t[t.length - 1] === "”") {
    return t.slice(1, -1);
  }
  return null;
}

function isMacPlatform(platform?: string): boolean {
  if (platform) return platform.toLowerCase().includes("mac");
  if (typeof navigator !== "undefined") {
    return /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || "");
  }
  return true;
}

function normalizeChordWord(w: string, mac: boolean): string | null {
  const low = w.trim().toLowerCase();
  if (!low) return null;
  if (low === "cmd" || low === "command" || low === "meta") return mac ? "cmd" : "control";
  if (low === "ctrl" || low === "control") return "control";
  if (low === "alt" || low === "option") return "option";
  if (low === "esc") return "escape";
  if (low === "enter") return "return";
  if (low.length === 1 && /^[a-z0-9]$/.test(low)) return low;
  if (/^f([1-9]|1[0-2])$/.test(low)) return low;
  if (VALID_KEYS.has(low)) return low;
  return null;
}

/**
 * Attempts a 0-ms deterministic match for an instant navigation/input phrase.
 * Returns `null` for complex requests that belong to the full planner.
 */
export function matchInstantCommand(
  rawText: string,
  options?: {
    nowMs?: number;
    platform?: string;
    pointer?: { x: number; y: number } | null;
  },
): InstantCommandPlan | null {
  if (!rawText || rawText.includes("\n") || rawText.length > MAX_TYPE_CHARS + 24) {
    return null;
  }
  const nowMs = options?.nowMs ?? Date.now();
  const mac = isMacPlatform(options?.platform);
  const cleaned = cleanPhrase(rawText);
  if (!cleaned) return null;
  const low = cleaned.toLowerCase();

  // 1. Scroll up/down [N | a little | a lot | more]
  const mScroll = SCROLL_RE.exec(low);
  if (mScroll) {
    const sign = mScroll[1] === "down" ? 1 : -1;
    let steps = DEFAULT_SCROLL_STEPS;
    if (mScroll[2]) {
      const n = Number.parseInt(mScroll[2], 10);
      if (!Number.isFinite(n) || n < 1 || n > MAX_SCROLL_STEPS) return null;
      steps = n;
    } else if (mScroll[3]) {
      steps = mScroll[3].includes("lot") ? 10 : mScroll[3] === "more" ? DEFAULT_SCROLL_STEPS : 2;
    }
    const dy = sign * steps;
    recordInstantScroll(0, dy, nowMs);
    return {
      kind: "scroll",
      tool: "scroll",
      arguments: { dx: 0, dy },
      spokenLabel: `Scrolled ${mScroll[1]}`,
    };
  }

  // 2. Page scroll ("scroll down half a page", "scroll up 2 pages")
  const mPageScroll = PAGE_SCROLL_RE.exec(low);
  if (mPageScroll) {
    const sign = mPageScroll[1] === "down" ? 1 : -1;
    const pages = mPageScroll[2]
      ? 0.5
      : NUM_WORDS[mPageScroll[3]] ?? Number.parseInt(mPageScroll[3], 10);
    if (!Number.isFinite(pages) || pages <= 0 || pages > 10) return null;
    const dy = Math.max(-MAX_SCROLL_STEPS, Math.min(MAX_SCROLL_STEPS, Math.round(sign * pages * PAGE_SCROLL_STEPS)));
    recordInstantScroll(0, dy, nowMs);
    return {
      kind: "scroll",
      tool: "scroll",
      arguments: { dx: 0, dy },
      spokenLabel: `Scrolled ${mPageScroll[1]} ${pages === 0.5 ? "half a page" : `${pages} page${pages === 1 ? "" : "s"}`}`,
    };
  }

  // 3. Page up / page down
  const mPageKey = PAGE_KEY_RE.exec(low);
  if (mPageKey) {
    const dy = mPageKey[1] === "down" ? PAGE_SCROLL_STEPS : -PAGE_SCROLL_STEPS;
    recordInstantScroll(0, dy, nowMs);
    return {
      kind: "scroll",
      tool: "scroll",
      arguments: { dx: 0, dy },
      spokenLabel: `Page ${mPageKey[1]}`,
    };
  }

  // 4. Another page / one more page
  if (ANOTHER_PAGE_RE.test(low)) {
    if (lastScroll && nowMs - lastScroll.atMs >= 0 && nowMs - lastScroll.atMs <= REPEAT_WINDOW_MS) {
      recordInstantScroll(lastScroll.dx, lastScroll.dy, nowMs);
      return {
        kind: "repeat_scroll",
        tool: "scroll",
        arguments: { dx: lastScroll.dx, dy: lastScroll.dy },
        spokenLabel: "Scrolled another page",
      };
    }
    if (!low.includes("page") && !low.includes("screen")) return null;
    recordInstantScroll(0, PAGE_SCROLL_STEPS, nowMs);
    return {
      kind: "scroll",
      tool: "scroll",
      arguments: { dx: 0, dy: PAGE_SCROLL_STEPS },
      spokenLabel: "Scrolled one more page",
    };
  }

  // 5. Repeat scroll ("again", "a little more") within 15s of last scroll
  const mRepeat = REPEAT_RE.exec(low);
  if (mRepeat && lastScroll && nowMs - lastScroll.atMs >= 0 && nowMs - lastScroll.atMs <= REPEAT_WINDOW_MS) {
    const scale = mRepeat[2] ? 0.5 : 1.0;
    const scaleVal = (v: number) =>
      v === 0 ? 0 : Math.sign(v) * Math.max(1, Math.round(Math.abs(v) * scale));
    const dx = scaleVal(lastScroll.dx);
    const dy = scaleVal(lastScroll.dy);
    recordInstantScroll(dx, dy, nowMs);
    return {
      kind: "repeat_scroll",
      tool: "scroll",
      arguments: { dx, dy },
      spokenLabel: mRepeat[2] ? "Scrolled a little more" : "Scrolled again",
    };
  }

  // 6. Next / previous tab
  const mTab = TAB_RE.exec(low);
  if (mTab) {
    const keys = mTab[1] === "next" ? ["control", "tab"] : ["control", "shift", "tab"];
    return {
      kind: "press",
      tool: "key",
      arguments: { keys },
      spokenLabel: mTab[1] === "next" ? "Switched to next tab" : "Switched to previous tab",
    };
  }

  // 7. Zoom in / out
  const mZoom = ZOOM_RE.exec(low);
  if (mZoom) {
    const mod = mac ? "cmd" : "control";
    const keys = [mod, mZoom[1] === "in" ? "=" : "-"];
    return {
      kind: "press",
      tool: "key",
      arguments: { keys },
      spokenLabel: mZoom[1] === "in" ? "Zoomed in" : "Zoomed out",
    };
  }

  // 8. Press <key chord>
  if (low.startsWith("press ")) {
    const rest = cleaned
      .slice(6)
      .replace(/^the\s+/i, "")
      .replace(/\s+(?:key|keys)$/i, "")
      .trim();
    const parts = rest.split(/[+\s]+/).filter(Boolean);
    if (parts.length >= 1 && parts.length <= 5) {
      const normalized: string[] = [];
      for (const p of parts) {
        const nk = normalizeChordWord(p, mac);
        if (!nk) return null;
        normalized.push(nk);
      }
      return {
        kind: "press",
        tool: "key",
        arguments: { keys: normalized },
        spokenLabel: `Pressed ${normalized.join("+")}`,
      };
    }
  }

  // 9. Click / double click / right click (requires known pointer coordinates)
  const mClick = CLICK_RE.exec(low);
  if (mClick && options?.pointer) {
    const token = mClick[1].replace(/[\s-]+/g, "").toLowerCase();
    const button = token === "rightclick" ? "right" : "left";
    const count = token === "doubleclick" ? 2 : 1;
    return {
      kind: "click",
      tool: "click",
      arguments: {
        x: Math.round(options.pointer.x),
        y: Math.round(options.pointer.y),
        button,
        count,
      },
      spokenLabel: count === 2 ? "Double-clicked" : button === "right" ? "Right-clicked" : "Clicked",
    };
  }

  // 10. Literal `type "..."` or short unquoted literal (never steals task phrases)
  if (low.startsWith("type ")) {
    const rest = cleaned.slice(5).trim();
    if (!rest) return null;
    const quoted = unquote(rest);
    let body = quoted ?? rest;
    if (quoted === null && (ARTICLE_START_RE.test(body) || TASKY_RE.test(body))) {
      return null;
    }
    if (!body || body.length > MAX_TYPE_CHARS || /[\r\n]/.test(body)) return null;
    return {
      kind: "type",
      tool: "type_text",
      arguments: { text: body },
      spokenLabel: `Typed "${body.slice(0, 40)}"`,
    };
  }

  return null;
}
