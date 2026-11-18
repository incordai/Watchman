// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Whether voice mode's character is standing on its place right now, kept apart from the stage
 * that draws it (ui/avatar/VrmAvatar.tsx). Changing page rebuilds the stage, and before this every
 * new stage walked the character in from the side and waved again (the owner, 2026-11-11: "on a
 * page change it should just load in the same place; the walk is only for when voice mode starts,
 * or when it was sent to sleep or away").
 *
 *   arrived   the walk-in played (VrmAvatar.tsx `walkIn`): a stage built after this stands in place;
 *   left      voice mode was ended (VoiceButton.tsx `end`) or the character walked off (sleep, go
 *             away: VrmAvatar.tsx `say` with `WALK_OFF_CLIP`): the next stage walks in again.
 */

import { isVoiceModeOpen, subscribeVoiceMode } from "./notificationSpeech";

let present = false;

/**
 * Voice mode closed and stayed closed this long: it ended, however it ended, and the next start
 * walks the character in. A page change closes and reopens it at once, well inside this.
 */
export const CLOSED_FOR_GOOD_MS = 1500;
let closedTimer: ReturnType<typeof setTimeout> | null = null;
subscribeVoiceMode(() => {
  if (closedTimer) clearTimeout(closedTimer);
  closedTimer = null;
  if (!isVoiceModeOpen()) {
    closedTimer = setTimeout(() => {
      closedTimer = null;
      if (!isVoiceModeOpen()) present = false;
    }, CLOSED_FOR_GOOD_MS);
  }
});

/** The character is on its place: a stage built now stands there with no walk-in. */
export const characterPresent = (): boolean => present;

/** The walk-in played. Called by VrmAvatar.tsx `walkIn`. */
export function markCharacterArrived(): void {
  present = true;
}

/** Voice mode ended or the character walked off: the next stage walks in. Called by VoiceButton.tsx `end` and VrmAvatar.tsx `say`. */
export function markCharacterLeft(): void {
  present = false;
}
