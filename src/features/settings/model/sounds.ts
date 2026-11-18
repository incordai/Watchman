// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { play, setEnabled, setVolume, type SoundName } from "cuelume";
import type { LinkedWorkItemUpdateCard } from "../../inbox/model/linkedWorkItemActivity";
import {
  allowsProjectNotification,
  type NotificationSubject,
} from "../../notifications/model/notificationPreferences";
import { inboxNotificationProject } from "../../notifications/model/notificationProjects";
import { readNotificationAloud } from "../../voice/model/notificationSpeech";
import { isWebClient } from "../../../platform/web/mode";

const KEY = "watchman.sounds";
const ENABLED_AT_KEY = "watchman.soundsEnabledAt";

export const SOUNDS_DEFAULT = true;

/** Soft enough to sit in the background while a turn runs in another app. */
export const SOUNDS_VOLUME = 0.55;

export const SOUNDS_CHANGE_EVENT = "watchman:sounds-change";

export type SoundCue =
  | "turnFinished"
  | "inputRequested"
  | "inboxUnseen"
  | "linkedActivity"
  | "updateAvailable"
  | "decisionWaiting"
  | "switch"
  | "copy";

const CUES: Record<SoundCue, SoundName> = {
  turnFinished: "success",
  // An agent's question or approval request (`announceSessionInput`).
  inputRequested: "arrival",
  inboxUnseen: "bloom",
  linkedActivity: "chime",
  updateAvailable: "arrival",
  // An Incord decision or a proxy reply waiting on the owner (`announceIncord`).
  decisionWaiting: "pulse",
  switch: "toggle",
  copy: "scan",
};

export function loadSoundsEnabled(): boolean {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw == null) return SOUNDS_DEFAULT;
    return raw === "1" || raw === "true";
  } catch {
    return SOUNDS_DEFAULT;
  }
}

export function saveSoundsEnabled(value: boolean) {
  const resuming = value && !loadSoundsEnabled();
  try {
    localStorage.setItem(KEY, value ? "1" : "0");
    if (resuming) localStorage.setItem(ENABLED_AT_KEY, String(Date.now()));
  } catch {
    // private mode / quota
  }
  applySoundEngine();
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<boolean>(SOUNDS_CHANGE_EVENT, { detail: value }),
  );
}

function applySoundEngine() {
  setEnabled(loadSoundsEnabled());
  setVolume(SOUNDS_VOLUME);
}

/** Apply the stored mute/volume before the first cue. */
export function initSounds() {
  applySoundEngine();
  if (isWebClient()) unlockOnGesture();
}

/**
 * A PHONE'S BROWSER STARTS SOUND ONLY INSIDE A TAP (the owner, 2026-11-03:
 * "mobile still gets no notification sound for allow/deny popups"). An audio
 * context made or resumed outside a tap stays suspended there, silently, and
 * the engine made its context at the first cue, which on the phone was the
 * approval itself, never a tap. So on the web client every tap makes the
 * context (silently, at volume 0) or wakes it, and [`scheduleSuspend`] never
 * puts it back to sleep: a suspended context could only be woken by the next
 * tap, which an approval arriving in the background never gives. The desktop
 * window plays without a tap and keeps its suspend.
 */
let gestureUnlock = false;
export function unlockOnGesture() {
  if (gestureUnlock || typeof document === "undefined") return;
  gestureUnlock = true;
  const unlock = () => {
    if (audioContext) {
      if (audioContext.state !== "running") void audioContext.resume().catch(() => undefined);
      return;
    }
    if (!loadSoundsEnabled()) return;
    setVolume(0);
    try {
      captureAudioContext(() => play("toggle"));
    } finally {
      setVolume(SOUNDS_VOLUME);
    }
  };
  for (const type of ["pointerdown", "touchend", "keydown"]) {
    document.addEventListener(type, unlock, { capture: true, passive: true });
  }
}

type ProjectSoundCue =
  | "turnFinished"
  | "inputRequested"
  | "inboxUnseen"
  | "linkedActivity";

/** Project cues require their subject so new sources cannot bypass project policy. */
export function playCue(cue: Exclude<SoundCue, ProjectSoundCue>): boolean;
export function playCue(
  cue: ProjectSoundCue,
  subject: NotificationSubject,
): boolean;
export function playCue(cue: SoundCue, subject?: NotificationSubject): boolean {
  if (!loadSoundsEnabled()) return false;
  if (subject && !allowsProjectNotification(subject)) return false;
  if (subject?.occurredAt !== undefined) {
    try {
      if (subject.occurredAt < Number(localStorage.getItem(ENABLED_AT_KEY)))
        return false;
    } catch {
      /* Audio can still play when storage is unavailable. */
    }
  }
  applySoundEngine();
  if (audioContext) play(CUES[cue]);
  else captureAudioContext(() => play(CUES[cue]));
  scheduleSuspend();
  return true;
}

/** Past the longest cue's tail (arrival, about 1.75 s), with room to spare. */
export const SOUNDS_SUSPEND_MS = 4_000;

let audioContext: AudioContext | undefined;
let suspendTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * The sound engine creates its shared AudioContext inside the first `play`
 * and never suspends it, so a running context keeps the system audio stream
 * open for the life of the app. Swap the constructor for that one call to keep
 * a handle; the engine resumes a suspended context on its own before playing.
 */
function captureAudioContext(run: () => void) {
  const Native =
    typeof window === "undefined" ? undefined : window.AudioContext;
  if (!Native) return run();
  window.AudioContext = class extends Native {
    constructor(options?: AudioContextOptions) {
      super(options);
      audioContext = this;
    }
  };
  try {
    run();
  } finally {
    window.AudioContext = Native;
  }
}

/**
 * Whether the cue just played could sound: the shared audio context asked to
 * run (which the engine does itself before playing, so this changes nothing),
 * and its state then, or the name of the error that refused it. No context
 * yet reads as "none". Read by `notifications/model/notifications.ts` for a
 * cue played while the window is on the floating bar, where its webview is
 * hidden, and logged there (`announceLog.ts` logCueAudio).
 */
export async function cueAudioState(): Promise<{ state: string } | { error: string }> {
  if (!audioContext) return { state: "none" };
  try {
    await audioContext.resume();
    return { state: audioContext.state };
  } catch (reason) {
    return { error: reason instanceof Error ? reason.name : String(reason) };
  }
}

function scheduleSuspend() {
  // Never on the web client: there only a tap can wake it ([`unlockOnGesture`]).
  if (!audioContext || isWebClient()) return;
  clearTimeout(suspendTimer);
  suspendTimer = setTimeout(() => {
    if (audioContext?.state === "running") {
      void audioContext.suspend().catch(() => undefined);
    }
  }, SOUNDS_SUSPEND_MS);
}

let announcedUpdate: string | undefined;
const announcedLinkedActivities = new Set<string>();

/** Remember each session's activity across notice unmounts when switching tabs. */
export function announceLinkedActivity(
  sessionId: string,
  card: LinkedWorkItemUpdateCard | undefined,
) {
  if (!card || card.status !== "ready") return;
  const key = JSON.stringify([
    sessionId,
    card.kind,
    card.repo.toLowerCase(),
    card.number,
    card.updatedAt,
  ]);
  if (announcedLinkedActivities.has(key)) return;
  announcedLinkedActivities.add(key);
  const subject: NotificationSubject = {
    projectId: inboxNotificationProject({ ...card, provider: "github" }).id,
    category: card.kind === "pr" ? "pullRequests" : "issues",
    occurredAt: card.updatedAt,
  };
  playCue("linkedActivity", subject);
  if (allowsProjectNotification(subject)) {
    void readNotificationAloud("activity", card.title ? `New activity on ${card.title}` : "", `activity:${key}`).catch(
      () => undefined,
    );
  }
}

/** One cue per available version, including a later probe of the same build. */
export function announceUpdateAvailable(version: string | null) {
  if (!version) {
    announcedUpdate = undefined;
    return;
  }
  if (announcedUpdate === version) return;
  announcedUpdate = version;
  playCue("updateAvailable");
  void readNotificationAloud("update", `Watchman ${version} is available`, `update:${version}`).catch(() => undefined);
}

/** Test helper: forget which notification cues already fired and the audio context. */
export function resetSoundCues() {
  announcedUpdate = undefined;
  announcedLinkedActivities.clear();
  clearTimeout(suspendTimer);
  audioContext = undefined;
}
