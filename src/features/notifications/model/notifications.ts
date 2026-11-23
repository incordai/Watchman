// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { HARNESS_TITLE, sessionDisplayTitle, type Session } from "../../sessions/model/session";
import { cueAudioState, loadSoundsEnabled, playCue } from "../../settings/model/sounds";
import { loadVoicePreferences } from "../../voice/model/voicePreferences";
import { projectName } from "../../../shared/lib/paths";
import { logAnnounce, logCueAudio, type AnnounceContext, type AnnounceOutcome } from "./announceLog";
import {
  allowsProjectNotification,
  type NotificationSubject,
} from "./notificationPreferences";
import { knownNotificationProject } from "./notificationProjects";
import {
  isVoiceModeOpen,
  readDecisionAloud,
  readNotificationAloud,
  sayProxyHandling,
  voiceModeSessionId,
} from "../../voice/model/notificationSpeech";
import { approvalDecision } from "../../voice/model/voiceDecisions";
import { usesProxyReview } from "../../memory/model/proxyReview";
import { placeNotice, setWindowFocus, setWindowOnBar, windowState } from "./noticePlace";

const KEY = "watchman.notifications";

/** Off until the user opts in; enabling asks the OS for permission. */
export const NOTIFICATIONS_DEFAULT = false;

export const NOTIFICATIONS_CHANGE_EVENT = "watchman:notifications-change";

/** Rust emits this with the session id when a notification is clicked. */
export const NOTIFICATION_CLICK_EVENT = "watchman:notification-click";

export type NotificationPermission =
  "prompt" | "granted" | "denied" | "unsupported";

export function loadNotificationsEnabled(): boolean {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw == null) return NOTIFICATIONS_DEFAULT;
    return raw === "1" || raw === "true";
  } catch {
    return NOTIFICATIONS_DEFAULT;
  }
}

export function saveNotificationsEnabled(value: boolean) {
  try {
    localStorage.setItem(KEY, value ? "1" : "0");
  } catch {
    // private mode / quota
  }
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<boolean>(NOTIFICATIONS_CHANGE_EVENT, { detail: value }),
  );
}

let permission: NotificationPermission = "prompt";

/** Last permission the OS reported; refreshed by the probes below. */
export function cachedNotificationPermission(): NotificationPermission {
  return permission;
}

export async function probeNotificationPermission(): Promise<NotificationPermission> {
  try {
    permission = await invoke<NotificationPermission>(
      "notification_permission",
    );
  } catch {
    permission = "unsupported";
  }
  return permission;
}

/** Shows the OS prompt when undecided; otherwise reports the current state. */
export async function requestNotificationPermission(): Promise<NotificationPermission> {
  try {
    permission = await invoke<NotificationPermission>(
      "request_notification_permission",
    );
  } catch {
    permission = "unsupported";
  }
  return permission;
}

export function openNotificationSettings(): Promise<void> {
  return invoke<void>("open_notification_settings");
}

/**
 * Tracked from Tauri's focus event rather than `document.hasFocus()`, which
 * WKWebView keeps reporting true after the window drops to the background.
 */
export function setWindowFocused(focused: boolean) {
  // The window's state lives with the place decision (`noticePlace.ts`), which every notice shares.
  setWindowFocus(focused);
}

/**
 * The window is minimized to the floating bar (minibar/hooks/useMinimizeToBar.ts),
 * which shows the approvals, questions, cards and replies in full: an OS
 * banner then only repeats it, so none is sent until the window is back.
 */
export function setOnFloatingBar(on: boolean) {
  setWindowOnBar(on);
}

/** Whether a popup can be raised at all: banners on, and the OS has not said no. */
function popupAllowed(): boolean {
  return loadNotificationsEnabled() && (permission === "granted" || permission === "prompt");
}

/**
 * A banner only earns its place while the user is looking elsewhere: another
 * app, or another session. The transcript already shows the change on the
 * session that is on screen.
 */
export function shouldNotify({
  enabled,
  permission,
  windowFocused,
  sessionVisible,
  onBar = false,
}: {
  enabled: boolean;
  permission: NotificationPermission;
  windowFocused: boolean;
  sessionVisible: boolean;
  /** Minimized to the floating bar, which already shows it ([`setOnFloatingBar`]). */
  onBar?: boolean;
}): boolean {
  if (!enabled || onBar || (windowFocused && sessionVisible)) return false;
  return permission === "granted" || permission === "prompt";
}

export type InputNotificationEvent = {
  kind: "approval" | "question";
  requestId: number;
};
export type NotificationEvent = "finished" | InputNotificationEvent;

type PendingInputNotification = {
  session: Session;
  event: InputNotificationEvent;
};

/** Track each request, including a new request in an already-waiting session. */
export function pendingInputNotifications(
  sessions: Session[],
): Map<string, PendingInputNotification> {
  const pending = new Map<string, PendingInputNotification>();
  for (const session of sessions) {
    if (session.inboxAsk) continue;
    for (const block of session.blocks) {
      if (block.approval && !block.approval.decided) {
        pending.set(
          JSON.stringify([session.id, "approval", block.approval.requestId]),
          {
            session,
            event: { kind: "approval", requestId: block.approval.requestId },
          },
        );
      }
    }
    if (session.pendingQuestion) {
      pending.set(
        JSON.stringify([
          session.id,
          "question",
          session.pendingQuestion.requestId,
        ]),
        {
          session,
          event: {
            kind: "question",
            requestId: session.pendingQuestion.requestId,
          },
        },
      );
    }
  }
  return pending;
}

/** App name, then the session title, then the reply itself. */
export type NotificationText = {
  title: string;
  subtitle: string;
  body: string;
};

const BODY_MAX = 240;

export function notificationText(
  session: Session,
  event: NotificationEvent,
): NotificationText {
  const title = "Watchman";
  const subtitle = sessionDisplayTitle(session.title, session.harness);
  const harness = HARNESS_TITLE[session.harness];
  if (event !== "finished") {
    if (event.kind === "question") {
      const question =
        session.pendingQuestion?.requestId === event.requestId
          ? session.pendingQuestion
          : undefined;
      const prompt = question?.title || question?.questions[0]?.prompt;
      return {
        title,
        subtitle,
        body: clip(prompt || `${harness} has a question for you`),
      };
    }
    const pending = session.blocks.find(
      (block) =>
        block.approval?.requestId === event.requestId &&
        !block.approval.decided,
    );
    const what = pending?.tool?.title || pending?.text;
    return {
      title,
      subtitle,
      body: clip(what ? `Approve: ${what}` : `${harness} needs your approval`),
    };
  }
  const reply = [...session.blocks]
    .reverse()
    .find((block) => block.role === "assistant" && block.text.trim());
  return {
    title,
    subtitle,
    body: clip(reply?.text || `${harness} finished`),
  };
}

/** First paragraph, whitespace collapsed; macOS wraps and truncates the rest. */
function clip(text: string): string {
  const paragraph =
    text
      .split(/\n\s*\n/)
      .map((part) => part.replace(/\s+/g, " ").trim())
      .find((part) => part.length > 0) ?? "";
  return paragraph.length > BODY_MAX
    ? `${paragraph.slice(0, BODY_MAX - 1)}…`
    : paragraph;
}

/**
 * Sends the banner when policy allows. Resolves true once the OS accepted it
 * so callers can skip the in-app cue: the OS sound stands in for it. A
 * rejected dispatch resolves false so the cue still plays.
 */
export async function notifySession(
  session: Session,
  event: NotificationEvent,
  sessionVisible: boolean,
): Promise<boolean> {
  if (session.inboxAsk) return false;
  const occurredAt = Date.now();
  const project = knownNotificationProject(session.cwd);
  if (!project) return false;
  return notifyProjectSession(session, event, sessionVisible, {
    projectId: project.id,
    category: event === "finished" ? "agentFinished" : "agentInput",
    occurredAt,
  });
}

/** A finished turn, announced from `App.tsx` when a session stops working. */
export function announceSessionFinished(
  session: Session,
  sessionVisible: boolean,
): Promise<void> {
  return announceSession(session, "finished", sessionVisible);
}

/** A question or approval request, announced by `hooks/useInputNotifications.ts`. */
export function announceSessionInput(
  session: Session,
  event: InputNotificationEvent,
  sessionVisible: boolean,
): Promise<void> {
  return announceSession(session, event, sessionVisible);
}

const handedBackApprovals = new Set<string>();
/** Far more than can be open at once; only ever a guard against announcing one twice. */
const HANDED_BACK_KEPT = 500;

/**
 * The proxy handed an approval back: now the agent really waits on the owner, so
 * its banner and cue come now, once a request. Its words are `readApprovalAloud`'s.
 * Called by `app/hooks/useHarnessPipeline.ts` onOwnerDecides.
 */
export function announceApprovalHandedBack(session: Session, requestId: number, sessionVisible: boolean): Promise<void> {
  const key = `${session.id}:${requestId}`;
  if (handedBackApprovals.has(key)) return Promise.resolve();
  if (handedBackApprovals.size >= HANDED_BACK_KEPT) handedBackApprovals.clear();
  handedBackApprovals.add(key);
  return announceSession(session, { kind: "approval", requestId }, sessionVisible, true);
}

/** One policy decision covers both the OS banner and its in-app sound fallback. */
async function announceSession(
  session: Session,
  event: NotificationEvent,
  sessionVisible: boolean,
  handedBack = false,
): Promise<void> {
  // Each decision on an approval or a question is logged (`announceLog.ts`):
  // the owner heard nothing for one and the log names why.
  const log = (outcome: AnnounceOutcome) => {
    if (event !== "finished") logAnnounce(event, outcome, announceContext(session, sessionVisible));
  };
  if (session.inboxAsk) return log("inbox_ask");
  const occurredAt = Date.now();
  const project = knownNotificationProject(session.cwd);
  if (!project) return log("project_unknown");
  const finished = event === "finished";
  const subject: NotificationSubject = {
    projectId: project.id,
    category: finished ? "agentFinished" : "agentInput",
    occurredAt,
  };
  log(handedBack ? "speech_proxy_hand_back" : speakSession(session, event, sessionVisible, subject));
  // The proxy is deciding, so nothing is asked of the owner yet: an Auto session's
  // tool calls would ding one by one with nobody needed (review, 2026-11-04).
  // `announceApprovalHandedBack` announces it if the proxy hands it back.
  if (!handedBack && event !== "finished" && event.kind === "approval" && usesProxyReview(session.harness, session.runtimeMode)) {
    return log("proxy_deciding");
  }
  const sent = await notifyProjectSession(
    session,
    event,
    sessionVisible,
    subject,
  );
  // An agent waiting on the owner always makes Watchman's own sound, banner or
  // not (the owner, 2026-11-04: approvals made no sound): a banner's sound is the
  // OS's to play, and do-not-disturb or a muted app silences it.
  if (sent && finished) return;
  const played = playCue(finished ? "turnFinished" : "inputRequested", subject);
  log(played ? "cue_played" : "cue_refused");
  // On the floating bar the window's webview is hidden: whether its audio may run.
  if (played && windowState().onBar && event !== "finished") logCueAudio(event, await cueAudioState());
}

/** A decision about one request, made before it reaches announceSession (`hooks/useInputNotifications.ts`). */
export function logInputDecision(
  session: Session,
  event: InputNotificationEvent,
  sessionVisible: boolean,
  outcome: Extract<AnnounceOutcome, "queued" | "coalesced">,
): void {
  logAnnounce(event, outcome, announceContext(session, sessionVisible));
}

/** The window and the settings, as each announcement line records them. */
function announceContext(session: Session, sessionVisible: boolean): AnnounceContext {
  return {
    project: projectName(session.cwd),
    sessionVisible,
    focused: windowState().focused,
    onBar: windowState().onBar,
    hidden: windowState().hidden,
    banners: loadNotificationsEnabled(),
    sound: loadSoundsEnabled(),
    speak: loadVoicePreferences().notifySpeak,
  };
}

/**
 * Says a session's notification aloud when the owner turned that on
 * (voice/model/readAloud.ts). The session on screen speaks for itself: its
 * reply is read by `readReplyAloud` and its approvals by `readApprovalAloud`
 * (both from App.tsx), so only its questions are said here. An approval the
 * proxy reviews is said only if the proxy hands it back (useHarnessPipeline.ts
 * `onOwnerDecides`).
 */
function speakSession(
  session: Session,
  event: NotificationEvent,
  sessionVisible: boolean,
  subject: NotificationSubject,
): AnnounceOutcome {
  if (!allowsProjectNotification(subject)) return "speech_project_muted";
  if (sessionVisible && (event === "finished" || event.kind === "approval")) return "speech_on_screen";
  // Hands-free voice mode's own session speaks for itself in voice mode's line (turnSpeech.ts, readAloud.ts): said here
  // too, it would be heard twice.
  const voiceMode = isVoiceModeOpen();
  if (voiceMode && voiceModeSessionId() === session.id) return "speech_voice_session";
  if (event !== "finished" && event.kind === "approval" && usesProxyReview(session.harness, session.runtimeMode)) {
    // In voice mode the owner hears that the proxy has it, in one short line (the owner, 2026-11-23).
    if (voiceMode) void sayProxyHandling(`approval:${session.id}:${event.requestId}`);
    return "speech_proxy_review";
  }
  // Handed to the speaker either way, which refuses while read-aloud for notifications is off (`notificationSpeech.ts`),
  // unless hands-free voice mode is open: then the run's notices are said whatever the switch says (the owner,
  // 2026-11-23: an orchestration run in voice mode was logged `speech_off` and the owner heard nothing).
  const spoken: AnnounceOutcome = voiceMode ? "spoke_voice_mode" : loadVoicePreferences().notifySpeak ? "spoke" : "speech_off";
  const name = sessionDisplayTitle(session.title, session.harness);
  if (event === "finished") {
    void readNotificationAloud("finished", `${name} is done`, `finished:${session.id}:${subject.occurredAt}`);
    return spoken;
  }
  const key = `${event.kind}:${session.id}:${event.requestId}`;
  if (event.kind === "question") {
    const question = session.pendingQuestion?.requestId === event.requestId ? session.pendingQuestion : undefined;
    const prompt = question?.title || question?.questions[0]?.prompt;
    void readNotificationAloud("question", prompt ? `${name} asks: ${prompt}` : "", key);
    return spoken;
  }
  const pending = session.blocks.find(
    (block) => block.approval?.requestId === event.requestId && !block.approval.decided,
  );
  const what = pending?.tool?.title || pending?.text;
  // In voice mode it is read with how to answer, and a spoken "approve" or "deny" answers it (voiceDecisions.ts).
  void readDecisionAloud("approval", what ? `${name} needs approval to: ${what}` : "", key, approvalDecision(session.id, event.requestId));
  return spoken;
}

/** Notification ids for the Incord engine's cards and replies; a click focuses Watchman (`App.tsx`). */
export const INCORD_NOTIFICATION_PREFIX = "incord-";

/**
 * Announces something the Incord engine needs the owner for — a decision card
 * or the proxy's reply (`ui/IncordCardToasts.tsx`) — once per `id`: an OS
 * banner too while Watchman is in the background, and always the in-app cue,
 * since a banner's own sound is the OS's to play or not. A project the owner
 * muted stays silent.
 */
const announcedIncord = new Set<string>();

export async function announceIncord(
  id: string,
  text: NotificationText,
  subject: NotificationSubject | null,
): Promise<void> {
  if (announcedIncord.has(id)) return;
  announcedIncord.add(id);
  if (subject && !allowsProjectNotification(subject)) return;
  // One place: the popup only while the window is out of view and a popup can be raised; otherwise the card
  // in the window alone (`noticePlace.ts`). The card waits hidden while its notice is the popup.
  const banner = placeNotice(id, { popupAllowed: popupAllowed() }) === "popup";
  if (banner) {
    try {
      await invoke("show_notification", {
        sessionId: `${INCORD_NOTIFICATION_PREFIX}${id}`,
        title: text.title,
        subtitle: text.subtitle,
        body: clip(text.body),
        sound: false,
      });
    } catch {
      // No banner reached the screen; the cue below still says so.
    }
  }
  playCue("decisionWaiting");
}

async function notifyProjectSession(
  session: Session,
  event: NotificationEvent,
  sessionVisible: boolean,
  subject: NotificationSubject,
): Promise<boolean> {
  if (!allowsProjectNotification(subject)) return false;
  if (event === "finished") {
    // A finished turn has no card in the window: its banner stays for a session the owner is not looking at.
    const decision = shouldNotify({
      enabled: loadNotificationsEnabled(),
      permission,
      windowFocused: windowState().focused,
      sessionVisible,
      onBar: windowState().onBar,
    });
    if (!decision) return false;
  } else if (placeNotice(`${session.id}:${event.kind}:${event.requestId}`, { popupAllowed: popupAllowed() }) !== "popup") {
    // An approval or a question has its card in the window: one place, so a focused window shows the card
    // alone, whichever session is open, and a banner comes only while the window is out of view.
    return false;
  }
  const { title, subtitle, body } = notificationText(session, event);
  try {
    await invoke("show_notification", {
      sessionId: session.id,
      title,
      subtitle,
      body,
      // A waiting agent's sound is Watchman's own (`announceSession`), so it isn't heard twice.
      sound: event === "finished" && loadSoundsEnabled(),
    });
    return true;
  } catch {
    return false;
  }
}
