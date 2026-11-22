// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Store an offset from the baseline rather than the computed CSS scale.
const FONT_SIZE_KEY = "watchman.fontSizeAdjustment";
const FONT_SIZE_CHANGED = "watchman:fontsizechange";
export const FONT_SIZE_MIN = -50;
export const FONT_SIZE_MAX = 50;
export const FONT_SIZE_STEP = 10;
const FONT_SIZE_BASELINE = 1.2;

/**
 * Keeps old or malformed preferences within the values shown by the slider.
 * Topic: watchman font sizing
 */
function normalizeFontSize(value: number) {
  if (!Number.isFinite(value)) return 0;
  const step = Math.round(value / FONT_SIZE_STEP) * FONT_SIZE_STEP;
  return Math.max(FONT_SIZE_MIN, Math.min(FONT_SIZE_MAX, step)) || 0;
}

/**
 * Returns the saved percentage relative to the new default font size.
 * Topic: watchman font sizing
 */
export function loadFontSize() {
  try {
    return normalizeFontSize(Number(localStorage.getItem(FONT_SIZE_KEY)));
  } catch {
    return 0;
  }
}

/**
 * Gives CSS and runtime-rendered text the same multiplier.
 * Topic: watchman font sizing
 */
export function fontSizeMultiplier(adjustment = loadFontSize()) {
  return FONT_SIZE_BASELINE * ((100 + adjustment) / 100);
}

/**
 * Updates typography without changing fixed layout dimensions.
 * Topic: watchman font sizing
 */
export function applyFontSize(adjustment = loadFontSize()) {
  document.documentElement.style.setProperty(
    "--watchman-font-scale",
    String(fontSizeMultiplier(adjustment)),
  );
}

/**
 * Saves the adjustment and applies it immediately in the current window.
 * Topic: watchman font sizing
 */
export function saveFontSize(value: number) {
  const adjustment = normalizeFontSize(value);
  try {
    localStorage.setItem(FONT_SIZE_KEY, String(adjustment));
  } catch {
    // Storage can be unavailable while the current window is still usable.
  }
  applyFontSize(adjustment);
  window.dispatchEvent(new CustomEvent<number>(FONT_SIZE_CHANGED, { detail: adjustment }));
}

/**
 * Keeps open windows and runtime text renderers in sync with the slider.
 * Topic: watchman font sizing
 */
export function watchFontSize(onChange: (adjustment: number) => void = applyFontSize) {
  // The initiating window receives the adjustment even if saving failed.
  const onLocalChange = (event: Event) => {
    onChange((event as CustomEvent<number>).detail);
  };
  // Other windows read the preference when storage changes.
  const onStorageChange = (event: StorageEvent) => {
    if (event.key === FONT_SIZE_KEY || event.key === null) onChange(loadFontSize());
  };
  window.addEventListener(FONT_SIZE_CHANGED, onLocalChange);
  window.addEventListener("storage", onStorageChange);
  return () => {
    window.removeEventListener(FONT_SIZE_CHANGED, onLocalChange);
    window.removeEventListener("storage", onStorageChange);
  };
}
