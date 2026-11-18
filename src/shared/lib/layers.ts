// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * One z-index scale for everything that floats over the app chrome. Panels and
 * buttons inside a surface stay below 50; anything that escapes its pane —
 * menus, dialogs, toasts — picks a layer from here so the order is decided in
 * one place instead of by whichever stray `z-50` was written last.
 */
export const LAYER = {
  /** Anchored menus, dropdowns, and pickers. */
  popover: 80,
  /** A flyout hung off an open popover. */
  submenu: 81,
  /** Modal dialogs and the command palette. */
  dialog: 90,
  /** Menus opened from controls inside a modal dialog. */
  dialogPopover: 91,
  /** Toasts, which outrank whatever they interrupt. */
  toast: 100,
  /**
   * Hover tooltips, over everything: a tooltip names the thing under the
   * pointer, which can sit in any of the layers above. On the popover layer
   * it hid behind the model picker (the owner, 2026-10-29).
   */
  tooltip: 110,
} as const;
