// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/** Matches the composer's `max-h-40`, so the field stops growing where it clips. */
export const COMPOSER_MAX_HEIGHT = 160;

type Resizable = {
  style: { height: string };
  scrollHeight: number;
};

const measured = new WeakMap<HTMLTextAreaElement, string>();

function measurementKey(el: HTMLTextAreaElement): string {
  const style = getComputedStyle(el);
  return [
    el.value,
    el.clientWidth,
    style.font,
    style.lineHeight,
    style.letterSpacing,
    style.textIndent,
    style.padding,
    el.style.height,
  ].join("\0");
}

/**
 * A warm tab already has the right height; don't collapse and reflow it again
 * when the tab is shown. Called by features/sessions/ui/Composer.tsx on
 * activation; every edit still goes through `resizeComposer`.
 */
export function restoreComposerSize(el: HTMLTextAreaElement) {
  if (measured.get(el) === measurementKey(el)) return;
  resizeComposer(el);
}

/** A hidden tab stays mounted with no layout box, so it reports 0 here. */
export function resizeComposer(el: Resizable, maxHeight = COMPOSER_MAX_HEIGHT) {
  if (el.scrollHeight === 0) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
  if (
    typeof HTMLTextAreaElement !== "undefined" &&
    el instanceof HTMLTextAreaElement
  ) {
    measured.set(el, measurementKey(el));
  }
}
