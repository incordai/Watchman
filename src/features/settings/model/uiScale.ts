// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { getCurrentWebview } from "@tauri-apps/api/webview";
import { isPhoneMode } from "../../../app/mobile/phoneLayout";

const UI_SCALE_KEY = "watchman.uiScale";

export const UI_SCALE_DEFAULT = 1;
/**
 * A phone starts larger: the desktop's text, read on a small screen held at
 * arm's length, was too small to read. Only the starting point — a scale the
 * owner picks in Settings › Appearance replaces it.
 */
export const UI_SCALE_PHONE_DEFAULT = 1.2;

/** The scale before the owner has picked one: larger on a phone (`phoneLayout.ts`). */
export function defaultUiScale(phone: boolean = isPhoneMode()): number {
  return phone ? UI_SCALE_PHONE_DEFAULT : UI_SCALE_DEFAULT;
}
export const UI_SCALE_MIN = 0.5;
export const UI_SCALE_MAX = 2;
export const UI_SCALE_STEP = 0.1;
export const UI_SCALE_PERCENTS = Array.from(
  { length: Math.round((UI_SCALE_MAX - UI_SCALE_MIN) / UI_SCALE_STEP) + 1 },
  (_, i) => Math.round((UI_SCALE_MIN + i * UI_SCALE_STEP) * 100),
);

/** Fired on `window` whenever the UI scale changes (detail: number). */
export const UI_SCALE_CHANGE_EVENT = "watchman:uiscalechange";

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function roundStep(value: number) {
  return Math.round(value * 10) / 10;
}

export function normalizeUiScale(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return UI_SCALE_DEFAULT;
  return roundStep(clamp(parsed, UI_SCALE_MIN, UI_SCALE_MAX));
}

export function loadUiScale(phone: boolean = isPhoneMode()): number {
  try {
    const raw = localStorage.getItem(UI_SCALE_KEY);
    if (raw == null) return defaultUiScale(phone);
    return normalizeUiScale(Number(raw));
  } catch {
    return defaultUiScale(phone);
  }
}

/** Persist first: `applyUiScale` dispatches synchronously, so listeners that
 * read the store must already see the new value. */
export function saveUiScale(value: number) {
  const next = normalizeUiScale(value);
  try {
    localStorage.setItem(UI_SCALE_KEY, String(next));
  } catch {
    // private mode / quota
  }
  return next;
}

/** The phone's viewport as `index.html` declares it, at 100%. */
const PHONE_VIEWPORT = "width=device-width, initial-scale=1.0, viewport-fit=cover";

/**
 * The viewport for a phone at `scale`: the page laid out as if the screen
 * were `scale` times narrower, which the browser then scales up to fill it.
 * The screen's width in the way it is held: iOS keeps `screen.width` as the
 * upright width when the phone is turned, so the short and long sides are
 * picked by orientation rather than read as they are.
 */
export function phoneViewport(
  scale: number,
  screenSize: { width: number; height: number },
  landscape: boolean,
): string {
  if (scale === UI_SCALE_DEFAULT) return PHONE_VIEWPORT;
  const short = Math.min(screenSize.width, screenSize.height);
  const long = Math.max(screenSize.width, screenSize.height);
  const width = Math.round((landscape ? long : short) / scale);
  return `width=${width}, initial-scale=${scale}, viewport-fit=cover`;
}

let followingTurns = false;

/**
 * Scales a phone through its viewport, not CSS zoom. Under CSS zoom the page
 * drew everything `scale` times larger while pop-ups (`shared/ui/Popover.tsx`)
 * still placed themselves against the real window, so at 120% they ran off
 * the right edge. A narrower viewport is the browser's own scaling: the window
 * the page measures is the one it draws in. Re-applied when the phone turns.
 */
function applyPhoneScale(scale: number) {
  const meta = document.querySelector<HTMLMetaElement>("meta[name='viewport']");
  if (!meta) return;
  const landscape = () => window.matchMedia("(orientation: landscape)").matches;
  meta.content = phoneViewport(scale, screen, landscape());
  document.documentElement.style.removeProperty("zoom");
  if (followingTurns) return;
  followingTurns = true;
  window.matchMedia("(orientation: landscape)").addEventListener("change", () => {
    meta.content = phoneViewport(loadUiScale(true), screen, landscape());
  });
}

/**
 * App-wide scaling via the native webview zoom (Chromium page zoom /
 * WebView2 zoom), so menu anchors, drag-resize deltas, and terminal layout —
 * all computed from getBoundingClientRect / clientX — stay consistent.
 * A phone scales through its viewport (`applyPhoneScale`). Outside Tauri
 * otherwise (plain `vite dev` in a browser) it falls back to CSS zoom.
 */
export async function applyUiScale(value: number) {
  const next = normalizeUiScale(value);
  if (isPhoneMode()) {
    applyPhoneScale(next);
    window.dispatchEvent(new CustomEvent<number>(UI_SCALE_CHANGE_EVENT, { detail: next }));
    return next;
  }
  try {
    await getCurrentWebview().setZoom(next);
    document.documentElement.style.removeProperty("zoom");
  } catch {
    // No Tauri runtime (browser dev): fall back to CSS zoom.
    document.documentElement.style.setProperty("zoom", String(next));
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent<number>(UI_SCALE_CHANGE_EVENT, { detail: next }),
    );
  }
  return next;
}

export function zoomInUiScale(current: number = loadUiScale()) {
  return normalizeUiScale(current + UI_SCALE_STEP);
}

export function zoomOutUiScale(current: number = loadUiScale()) {
  return normalizeUiScale(current - UI_SCALE_STEP);
}

/**
 * Ctrl/Cmd + +, -, 0 — the browser-standard zoom keys. `+` arrives as `=`
 * (unshifted) or `+` (shifted) depending on layout; `-` arrives as `-`
 * (unshifted) or `_` (shifted). Numpad keys report via `code`.
 */
export function uiScaleCommand(e: {
  key: string;
  code: string;
}): "zoom-in" | "zoom-out" | "zoom-reset" | null {
  if (e.code === "NumpadAdd" || e.key === "+" || e.key === "=") return "zoom-in";
  if (e.code === "NumpadSubtract" || e.key === "-" || e.key === "_") {
    return "zoom-out";
  }
  if (e.code === "Numpad0" || e.key === "0") return "zoom-reset";
  return null;
}

export function subscribeUiScale(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(UI_SCALE_CHANGE_EVENT, onStoreChange);
  return () => window.removeEventListener(UI_SCALE_CHANGE_EVENT, onStoreChange);
}
