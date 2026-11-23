// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { appLog } from "../../../shared/appLog";

/*
 * Why an agent's approval or question made no sound and said nothing: one line
 * per decision in Watchman's own log (`shared/appLog.ts`, `watchman.log` in
 * app data), written by `notifications.ts` announceSession and speakSession and
 * by `hooks/useInputNotifications.ts`, which decides what is announced at all.
 * Ravi, 2026-11-02: an approval on the floating bar played nothing; the log
 * names the branch instead of a guess. No message text, no path but the
 * project's name.
 */

/** Where the announcement of one request went. */
export type AnnounceOutcome =
  /** `useInputNotifications`: handed to announceSession. */
  | "queued"
  /** `useInputNotifications`: another request of the same session went first; this one waits for the next change. */
  | "coalesced"
  /** The session is the Inbox's ask, which announces itself. */
  | "inbox_ask"
  /** Its folder is not a known project, so neither sound nor speech. */
  | "project_unknown"
  /** The in-app cue was played. */
  | "cue_played"
  /** The cue was refused: sounds off, the project's rule, or raised before sounds were turned on. */
  | "cue_refused"
  /** Speech: the project's rule mutes it. */
  | "speech_project_muted"
  /** Speech: the session is on screen and speaks its own approvals (`readApprovalAloud`). */
  | "speech_on_screen"
  /** Speech: the proxy reviews this approval first. */
  | "speech_proxy_review"
  /** Speech: the proxy handed it back, and `readApprovalAloud` says it. */
  | "speech_proxy_hand_back"
  /** No banner and no cue: the proxy is deciding, and the owner isn't asked yet. */
  | "proxy_deciding"
  /** Speech: the read-aloud setting for notifications is off. */
  | "speech_off"
  /** Speech: handed to the speaker (`readNotificationAloud`). */
  | "spoke"
  /** Speech: hands-free voice mode is open, so it is said in voice mode's line whatever the switches say (2026-11-23). */
  | "spoke_voice_mode"
  /** Speech: it is voice mode's own session, which speaks for itself in voice mode's line. */
  | "speech_voice_session";

/** What the window and the settings were when it was decided. */
export type AnnounceContext = {
  project: string;
  sessionVisible: boolean;
  focused: boolean;
  onBar: boolean;
  hidden: boolean;
  banners: boolean;
  sound: boolean;
  speak: boolean;
};

/** The request a line is about. */
export type AnnouncedRequest = { kind: "approval" | "question"; requestId: number };

/** One log line's detail: `key=value` pairs, no free text. */
export function announceLine(request: AnnouncedRequest, outcome: AnnounceOutcome, context: AnnounceContext): string {
  const flag = (on: boolean) => (on ? "1" : "0");
  return [
    `request=${request.requestId}`,
    `kind=${request.kind}`,
    `outcome=${outcome}`,
    `project=${context.project.replace(/\s+/g, "_") || "-"}`,
    `visible=${flag(context.sessionVisible)}`,
    `focused=${flag(context.focused)}`,
    `bar=${flag(context.onBar)}`,
    `hidden=${flag(context.hidden)}`,
    `banners=${flag(context.banners)}`,
    `sound=${flag(context.sound)}`,
    `speak=${flag(context.speak)}`,
  ].join(" ");
}

/** Writes one decision about `request` to the app log. */
export function logAnnounce(request: AnnouncedRequest, outcome: AnnounceOutcome, context: AnnounceContext): void {
  appLog("notify.input", announceLine(request, outcome, context));
}

/**
 * Whether a cue played on the floating bar could sound: the audio context's
 * state once asked to run, or the error that refused it. The window is hidden
 * then, and a hidden webview may not be allowed to play.
 */
export function logCueAudio(request: AnnouncedRequest, result: { state: string } | { error: string }): void {
  const outcome = "state" in result ? `state=${result.state}` : `error=${result.error}`;
  appLog("notify.cue_audio", `request=${request.requestId} kind=${request.kind} ${outcome}`);
}
