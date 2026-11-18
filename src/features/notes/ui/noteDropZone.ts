// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/** A second drop within this many ms of the last is the same drop seen twice. */
export const REPEAT_DROP_MS = 250;

/**
 * Whether a drag carries files (the browser's and Firefox's file types).
 * Called by `useNoteImageDrop`'s drag-over and drop handlers; calls nothing.
 */
export function hasDroppedFiles(data: DataTransfer | null): data is DataTransfer {
  if (!data) return false;
  return [...data.types].some(
    (type) => type === "Files" || type === "application/x-moz-file",
  );
}

/**
 * A webview drag position in CSS pixels: past the window's CSS size it was
 * given in physical pixels, so it is divided by the device pixel ratio.
 * Called by `overDropZone`; calls nothing.
 */
export function toClientPoint(
  x: number,
  y: number,
  view: Pick<Window, "devicePixelRatio" | "innerWidth" | "innerHeight">,
) {
  const scale = view.devicePixelRatio || 1;
  if (scale !== 1 && (x > view.innerWidth || y > view.innerHeight)) {
    return { x: x / scale, y: y / scale };
  }
  return { x, y };
}

/**
 * Whether a webview drag position is over the note's drop zone.
 * Called by `useNoteImageDrop`'s webview listener; calls `toClientPoint`.
 */
export function overDropZone(
  zone: Pick<Element, "getBoundingClientRect"> | null,
  x: number,
  y: number,
  view: Pick<Window, "devicePixelRatio" | "innerWidth" | "innerHeight">,
): boolean {
  if (!zone) return false;
  const point = toClientPoint(x, y, view);
  const rect = zone.getBoundingClientRect();
  return (
    point.x >= rect.left &&
    point.x <= rect.right &&
    point.y >= rect.top &&
    point.y <= rect.bottom
  );
}

/**
 * Whether a drop at `now` repeats the one at `lastDropAt` (the webview and the
 * page can both report one drop).
 * Called by `useNoteImageDrop`'s drop handlers; calls nothing.
 */
export function isRepeatDrop(lastDropAt: number, now: number): boolean {
  return now - lastDropAt < REPEAT_DROP_MS;
}
