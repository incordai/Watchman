// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Whether the settings shortcut recorder (features/settings/ui/SettingsView.tsx,
 * `data-shortcut-recorder-active`) owns the next key combination. It records
 * only while focused, so the focused element answers this without a
 * document-wide query, which walked the whole page on every keystroke. Read by
 * the workspace keydown handler in app/App.tsx before any binding runs.
 */
export function shortcutRecorderActive(): boolean {
  return (
    document.activeElement?.getAttribute("data-shortcut-recorder-active") ===
    "true"
  );
}
