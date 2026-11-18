// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { isSpeaking, speak } from "./speech";
import { spokenCard, spokenNotification, type SpokenNotificationKind } from "./spokenReply";
import { loadVoicePreferences } from "./voicePreferences";
import { logSpeech } from "./speechLog";

/*
 * Notifications said aloud, in their own voice (Settings › General › Alerts).
 * Kept apart from readAloud.ts, which reads replies through the agents'
 * harnesses, so the notification and sound modules that call this stay light.
 */

/**
 * The voice mode (VoiceMode.tsx) is open: replies are spoken whether or not
 * the owner turned reading aloud on in Settings (readAloud.ts), and
 * notifications are not. Set by voice/ui/VoiceButton.tsx.
 */
let voiceModeOpen = false;
/** The session whose chat box voice mode was opened from; null for the Chat page's. */
let voiceModeSession: string | null = null;
const voiceModeListeners = new Set<() => void>();
export function setVoiceModeOpen(open: boolean, sessionId?: string) {
  const changed = open !== voiceModeOpen;
  voiceModeOpen = open;
  voiceModeSession = open ? (sessionId ?? null) : null;
  if (changed) logSpeech("voice-mode", { open, session: voiceModeSession });
  if (changed) for (const listener of voiceModeListeners) listener();
}
export const isVoiceModeOpen = () => voiceModeOpen;
/** Heard when voice mode opens or ends: the composer's jump game keeps out of hands-free (sessions/ui/Composer.tsx). */
export function subscribeVoiceMode(listener: () => void) {
  voiceModeListeners.add(listener);
  return () => {
    voiceModeListeners.delete(listener);
  };
}
export const voiceModeSessionId = () => voiceModeSession;

/**
 * Says a notification's words in the notifications' own voice, when the
 * owner turned spoken notifications on. Never while a voice is in use
 * (hands-free open, or anything being said): it would talk over it, and the
 * notification's ping (notifications.ts, sounds.ts) still plays beside this.
 */
export function speakNotification(words: string, what = "notification"): Promise<void> {
  const prefs = loadVoicePreferences();
  const refusedBy = !prefs.notifySpeak ? "notify-off" : voiceModeOpen ? "voice-mode" : isSpeaking() ? "speaking" : null;
  logSpeech("notification", { what, allowedBy: refusedBy ? null : "notify", refusedBy, voiceMode: voiceModeOpen, chars: words.length });
  if (refusedBy) return Promise.resolve();
  return speak(words, {
    voiceName: prefs.notifySpeechVoice || undefined,
    lang: prefs.language || undefined,
    source: prefs.notifySource,
    engineVoice: prefs.notifyEngineVoice,
    systemFallback: false,
  });
}

/** Notifications already said, by key, so a re-render or a re-fetch does not say one twice. */
const spokenKeys = new Set<string>();

/**
 * Says a notification's main line (`line`; its kind's name when empty), once
 * per `key`. The callers, one per kind of notification, check the project's
 * notification rules first:
 *   finished, question, approval in another session — notifications/model/notifications.ts `speakSession`
 *   proxy replies — notifications/ui/IncordCardToasts.tsx
 *   inbox activity — inbox/hooks/useInboxUnseen.ts
 *   a linked PR or issue's activity, an update — settings/model/sounds.ts
 *   reminders — notifications/hooks/useSessionReminders.ts
 * Decision cards come through `readCardAloud` below, and approvals in the
 * open session through readAloud.ts `readApprovalAloud`.
 */
export async function readNotificationAloud(
  kind: SpokenNotificationKind,
  line: string,
  key: string,
): Promise<void> {
  if (spokenKeys.has(key)) return;
  spokenKeys.add(key);
  await speakNotification(spokenNotification(kind, line), kind);
}

/**
 * Says an Incord decision card's title once. Called by
 * notifications/ui/IncordCardToasts.tsx for the card in front.
 */
export async function readCardAloud(card: { token: string; title: string }): Promise<void> {
  const key = `card:${card.token}`;
  if (spokenKeys.has(key)) return;
  spokenKeys.add(key);
  await speakNotification(spokenCard(card), "card");
}
