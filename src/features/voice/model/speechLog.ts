// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { appLog } from "../../../shared/appLog";
import { loadVoicePreferences } from "./voicePreferences";

/*
 * One line in watchman.log (shared/appLog.ts) for every decision to say
 * something out loud, or not to: who asked, why it was allowed or refused,
 * and the state that decided it (voice mode, the two Settings switches, the
 * window). A reply heard when it should not be is then read in the log, not
 * guessed (the owner, 2026-10-31: replies spoken with read-aloud off).
 *
 * Called by every path that reaches speech.ts `speak`:
 *   replies — readAloud.ts `readReplyAloud` (useSubmitSession.ts, ChatPage.tsx)
 *   the hands-free acknowledgement — readAloud.ts `acknowledgeSend`
 *   notifications — notificationSpeech.ts `speakNotification`
 *   Settings' Try buttons — ui/VoicePage.tsx, ui/NotificationVoiceSetting.tsx
 * The words themselves are not logged, only their length.
 */

/** Which page this window is: index (the main window), minibar, game, quick-composer. */
function windowName(): string {
  if (typeof location === "undefined") return "none";
  const page = location.pathname.split("/").pop() ?? "";
  return page.replace(/\.html$/, "") || "index";
}

export type SpeechFields = Record<string, string | number | boolean | null | undefined>;

/** Logs `speech.<event>` with `fields`, and the switches and window as they are now. */
export function logSpeech(event: string, fields: SpeechFields): void {
  const prefs = loadVoicePreferences();
  const all: SpeechFields = { ...fields, readAloud: prefs.readAloud, notify: prefs.notifySpeak, window: windowName() };
  const detail = Object.entries(all)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${value === null ? "none" : String(value)}`)
    .join(" ");
  appLog(`speech.${event}`, detail);
}
