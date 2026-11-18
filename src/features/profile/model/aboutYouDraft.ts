// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * The words of an unfinished spoken note about the owner, kept on this device
 * (text only, never audio) so a long note isn't lost when no model could
 * write it up, or when the owner closes the window. Cleared when the note is
 * used for the form, or when the owner starts over.
 */

const KEY = "watchman.profile.noteDraft";

export function loadNoteDraft(): string {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

/** Keeps `text`; an empty note clears the draft. */
export function saveNoteDraft(text: string): void {
  try {
    if (text.trim()) localStorage.setItem(KEY, text);
    else localStorage.removeItem(KEY);
  } catch {
    // Storage unavailable: the note lasts while the window is open.
  }
}

export function clearNoteDraft(): void {
  saveNoteDraft("");
}
