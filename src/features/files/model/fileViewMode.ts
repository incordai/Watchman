// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { MarkdownViewMode } from "../../sessions/ui/MarkdownModeToggle";

/**
 * The Preview/Source choice for Markdown and SVG file tabs, read and written
 * by src/features/files/ui/FileEditor.tsx. Review tabs, notes, skills and plans
 * keep their own per-item modes through useMarkdownMode and never touch this.
 */
const KEY = "watchman.fileViewMode";

// Holds a choice only while storage failed to keep it, so later files in this
// window still open in that view when localStorage is unavailable.
let unsaved: MarkdownViewMode | null = null;

/** The view a previewable file opens in until that file gets its own choice. */
export function loadFileViewMode(): MarkdownViewMode {
  if (unsaved) return unsaved;
  try {
    return localStorage.getItem(KEY) === "source" ? "source" : "preview";
  } catch {
    return "preview";
  }
}

export function saveFileViewMode(mode: MarkdownViewMode): void {
  try {
    localStorage.setItem(KEY, mode);
    unsaved = null;
  } catch {
    unsaved = mode;
  }
}
