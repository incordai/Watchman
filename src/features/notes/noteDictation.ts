// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { spokenSend } from "../voice/model/dictation";

/*
 * Speaking into a note (the owner, 2026-11-02: "notes: add voice"): what a
 * spoken phrase types, and where. Used by `ui/NoteDictateButton.tsx` (the
 * phrases) and `ui/NotesView.tsx` NoteEditor (placing them at the cursor).
 * Sibling: the chat box's dictation (`voice/ui/VoiceButton.tsx`), which also
 * sends on a spoken "send"; a note has nothing to send.
 */

/** The text a phrase types into a note: as heard, except a lone send word ("Send.", "Go."), which types nothing. */
export function notePhrase(heard: string): string {
  const text = heard.trim();
  const spoken = spokenSend(text);
  return spoken.send && !spoken.text ? "" : text;
}

/**
 * `value` with `text` typed over `start`..`end`, a space put between it and
 * a word right before or after it, and where the cursor lands after it.
 */
export function insertSpoken(value: string, start: number, end: number, text: string): { value: string; cursor: number } {
  const before = value.slice(0, start);
  const after = value.slice(end);
  const lead = before && !/\s$/.test(before) ? " " : "";
  const trail = after && !/^\s/.test(after) ? " " : "";
  const typed = `${lead}${text}${trail}`;
  return { value: `${before}${typed}${after}`, cursor: before.length + lead.length + text.length };
}
