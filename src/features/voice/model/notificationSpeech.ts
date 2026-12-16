// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { keepEngineVoiceHot } from "./engineSpeech";
import { isSpeaking, speak } from "./speech";
import { spokenCard, spokenNotification, type SpokenNotificationKind } from "./spokenReply";
import { loadVoicePreferences } from "./voicePreferences";
import { logSpeech } from "./speechLog";
import { SPEECH_RANK, speechQueue, type SpeechRank } from "./speechQueue";
import { offerDecision, type VoiceDecision } from "./voiceDecisions";

/*
 * Notifications said aloud, in their own voice (Settings › General › Alerts).
 * Kept apart from readAloud.ts, which reads replies through the agents'
 * harnesses, so the notification and sound modules that call this stay light.
 *
 * HANDS-FREE VOICE MODE HEARS THE RUN (the owner, 2026-11-23: an orchestration run with voice mode open, and the owner heard
 * nothing; every notice was logged `refusedBy=notify-off voiceMode=true`). While voice mode is open, the run's notices
 * (`voiceModeRank`) are said in voice mode's own line (speechQueue.ts), WHATEVER the notification and read-aloud switches
 * say: a decision that needs the owner with how to answer it by voice (`readDecisionAloud`, `readCardAloud`), one the proxy
 * handles as one short line (`sayProxyHandling`), never more.
 */

/**
 * The voice mode (VoiceMode.tsx) is open: replies are spoken whether or not
 * the owner turned reading aloud on in Settings (readAloud.ts), and so are the
 * run's notices (`voiceModeRank`). Set by voice/ui/VoiceButton.tsx.
 */
let voiceModeOpen = false;
/** The session whose chat box voice mode was opened from; null for the Chat page's. */
let voiceModeSession: string | null = null;
const voiceModeListeners = new Set<() => void>();
/** Keep both STT and Kokoro TTS hot every 8 min (well below Inmem's idle unload) while hands-free is open. */
const VOICE_KEEP_HOT_INTERVAL_MS = 8 * 60_000;
let voiceKeepHotTimer: ReturnType<typeof setInterval> | null = null;

function syncVoiceKeepHot(open: boolean) {
  if (!open) {
    if (voiceKeepHotTimer !== null) {
      clearInterval(voiceKeepHotTimer);
      voiceKeepHotTimer = null;
    }
    return;
  }
  const ping = () => {
    if (!voiceModeOpen) return;
    const includeTts = loadVoicePreferences().voiceSource === "engine";
    void keepEngineVoiceHot(includeTts);
  };
  ping();
  if (voiceKeepHotTimer === null) {
    voiceKeepHotTimer = setInterval(ping, VOICE_KEEP_HOT_INTERVAL_MS);
  }
}

export function setVoiceModeOpen(open: boolean, sessionId?: string) {
  const nextSession = open ? (sessionId ?? null) : null;
  const changed = open !== voiceModeOpen || nextSession !== voiceModeSession;
  voiceModeOpen = open;
  voiceModeSession = nextSession;
  syncVoiceKeepHot(open);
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
 * While Whiteboard is open or active, Watchman reads ONLY what is written on the
 * whiteboard and suppresses chat/coding replies (`turnSpeech.ts`, `readAloud.ts`).
 */
let whiteboardSpeechOnly = false;
export function setWhiteboardSpeechOnly(on: boolean) {
  whiteboardSpeechOnly = on;
}
export const isWhiteboardSpeechOnly = () => whiteboardSpeechOnly;

/** What a notice is, for the log and for voice mode's line. */
type NoticeKind = SpokenNotificationKind | "card";

/**
 * The run's notices, said in voice mode whatever the switches say, and the line each takes: what waits on the owner first,
 * what only tells them after the agents' own words. The inbox, a linked PR's activity, updates and reminders are not the
 * run: voice mode keeps them quiet, as it always did.
 */
function voiceModeRank(what: string): SpeechRank | undefined {
  // Read when asked, not as this module loads: speechQueue.ts imports this module back (for `isVoiceModeOpen`).
  switch (what) {
    case "approval":
    case "question":
    case "decision":
    case "card":
      return SPEECH_RANK.approval;
    case "finished":
    case "proxy":
      return SPEECH_RANK.progress;
    default:
      return undefined;
  }
}

/** How to answer a decision read out in voice mode (voiceCommands.ts "approve", "deny"). */
const HOW_TO_ANSWER = "Say approve or deny.";

/**
 * Says a notification's words in the notifications' own voice, when the
 * owner turned spoken notifications on. Never while a voice is in use
 * (anything being said): it would talk over it, and the notification's ping
 * (notifications.ts, sounds.ts) still plays beside this. In voice mode a run's
 * notice (`voiceModeRank`) is said in voice mode's line instead, in its turn,
 * whatever the switches say; any other notice keeps quiet there.
 */
export function speakNotification(words: string, what: NoticeKind | "notification" = "notification"): Promise<void> {
  const prefs = loadVoicePreferences();
  const rank = voiceModeOpen ? voiceModeRank(what) : undefined;
  if (rank !== undefined) {
    logSpeech("notification", { what, allowedBy: "voice-mode", refusedBy: null, voiceMode: true, chars: words.length });
    return speechQueue.say(rank, words);
  }
  const refusedBy = !prefs.notifySpeak ? "notify-off" : voiceModeOpen ? "voice-mode" : isSpeaking() ? "speaking" : null;
  logSpeech("notification", { what, allowedBy: refusedBy ? null : "notify", refusedBy, voiceMode: voiceModeOpen, chars: words.length });
  if (refusedBy) return Promise.resolve();
  return speak(words, {
    voiceName: prefs.notifySpeechVoice || undefined,
    lang: prefs.language || undefined,
    source: prefs.notifySource,
    engineVoice: prefs.notifyEngineVoice,
    systemFallback: false,
    what,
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
 * A decision that needs the owner (an agent's approval in a session not on screen), once per `key`. In voice mode it is
 * read with how to answer and `offer` is what a spoken "approve" or "deny" answers; otherwise it is an ordinary notice.
 * Called by notifications/model/notifications.ts `speakSession`.
 */
export async function readDecisionAloud(kind: "approval", line: string, key: string, offer: VoiceDecision | null): Promise<void> {
  if (!voiceModeOpen) return readNotificationAloud(kind, line, key);
  if (spokenKeys.has(key)) return;
  spokenKeys.add(key);
  if (offer) offerDecision(offer);
  await speakNotification(offer ? `${spokenNotification(kind, line)} ${HOW_TO_ANSWER}` : spokenNotification(kind, line), kind);
}

/** What voice mode says, once, for what the memory proxy is handling (the owner's words, 2026-11-23). */
export const PROXY_HANDLING_LINE = "The proxy is taking care of a worker's request; I'll tell you if it needs you.";
/** The line is not said again within this time: an orchestration's workers ask often, and one line covers them all. */
export const PROXY_LINE_QUIET_MS = 60_000;
let proxyLineAt: number | null = null;

/**
 * In voice mode, a request the proxy handles gets `PROXY_HANDLING_LINE` and nothing more: no title, no details, and not
 * again within `PROXY_LINE_QUIET_MS`. Nothing outside voice mode (the proxy's work asks nothing of the owner). Called for a
 * proxy-reviewed approval (notifications.ts `speakSession`) and a card the proxy is still deciding (`readCardAloud`).
 */
export async function sayProxyHandling(key: string, now = Date.now()): Promise<void> {
  if (!voiceModeOpen) return;
  if (proxyLineAt !== null && now - proxyLineAt < PROXY_LINE_QUIET_MS) {
    logSpeech("notification", { what: "proxy-handling", allowedBy: null, refusedBy: "said-recently", voiceMode: true, key });
    return;
  }
  proxyLineAt = now;
  logSpeech("notification", { what: "proxy-handling", allowedBy: "voice-mode", refusedBy: null, voiceMode: true, key });
  await speechQueue.say(SPEECH_RANK.progress, PROXY_HANDLING_LINE);
}

/**
 * Says an Incord decision card's title once. Called by
 * notifications/ui/IncordCardToasts.tsx for the card in front. In voice mode a card the proxy is deciding
 * (`proxyHandles`) gets the proxy's one line; a card that needs the owner is read with how to answer when it can be
 * answered by voice (`answer`: a yes-or-no card that needs no PIN), and answered by the next "approve" or "deny".
 */
export async function readCardAloud(
  card: { token: string; title: string },
  options: { proxyHandles?: boolean; answer?: VoiceDecision["answer"] } = {},
): Promise<void> {
  const key = `card:${card.token}`;
  if (voiceModeOpen && options.proxyHandles) return sayProxyHandling(key);
  if (spokenKeys.has(key)) return;
  spokenKeys.add(key);
  if (voiceModeOpen && options.answer) {
    offerDecision({ key, answer: options.answer });
    await speakNotification(`${spokenCard(card)} ${HOW_TO_ANSWER}`, "card");
    return;
  }
  await speakNotification(spokenCard(card), "card");
}

export function resetNotificationSpeechForTests() {
  spokenKeys.clear();
  proxyLineAt = null;
}
