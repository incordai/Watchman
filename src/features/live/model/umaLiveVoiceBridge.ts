// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Shared reactive bridge between Uma Live (`ChatPage` + `WatchmanLiveStage`)
 * and `VoiceButton` (`CHAT_VOICE_SCOPE`).
 *
 * Guarantees two invariants while Uma Live is active:
 * 1. Hands-free Uma voice starts automatically on Live open (no "Hey Uma" needed)
 *    and ends cleanly when Live closes — sharing ONE microphone stream.
 * 2. The floating 3D VRM `<VoiceMode />` portal is suppressed while Uma Live is
 *    open so ONLY ONE Uma renders (zero duplicate VRM in VRAM).
 */

import type { Capture, OpenCapture } from "../../voice/model/dictation";
import {
  formatRecentMeetingContext,
  saveLiveMeetingToWatchmanNotes,
  type LiveMeetingSessionState,
  type UmaMeetingVoiceMode,
} from "./liveMeetingNotes";

export interface ChatVoiceBridgeControls {
  open: () => void;
  end: () => void;
  toggleMute: () => void;
  isMuted: () => boolean;
  isVoiceActive: () => boolean;
  micLevel: () => number;
}

export interface LiveVisionFrame {
  name: string;
  mimeType: "image/jpeg" | "image/png";
  data: string;
  label: string;
}

export interface LiveVisionSnapshot {
  frames: LiveVisionFrame[];
  activeWindowLabel?: string;
  openWindowsSummary?: string;
  windowTextContext?: string;
}

export type LiveVisionProvider = (opts?: { includeWindowText?: boolean }) => Promise<LiveVisionSnapshot | null>;

let umaLiveActive = false;
let chatVoiceControls: ChatVoiceBridgeControls | null = null;
let liveVisionProvider: LiveVisionProvider | null = null;
let liveDecodedAudioOpen: OpenCapture | null = null;
let pendingAutoStart = false;
let stateVersion = 0;

// ── Public Meeting + Silent / Talk-on-Demand + Auto-Saved Meeting Note state ──
let meetingSession: LiveMeetingSessionState | null = null;
let meetingAutoSaveTimer: number | null = null;
let meetingNoteSavedCount = 0;
let meetingLastSavedTitle: string | null = null;

// ── Ephemeral hang.live-style in-stage chat (stays ONLY inside Live, readable by Uma) ──
export interface LiveStageChatEntry {
  id: string;
  atMs: number;
  sender: string;
  senderKind: "local" | "uma" | "peer";
  text: string;
}

let liveStageChatEntries: LiveStageChatEntry[] = [];
let latestUmaStageBubble: { id: string; text: string; atMs: number } | null = null;

const activeListeners = new Set<() => void>();
const voiceStateListeners = new Set<() => void>();

function emitActive(): void {
  for (const fn of activeListeners) fn();
}

export function notifyUmaLiveVoiceState(): void {
  stateVersion += 1;
  for (const fn of voiceStateListeners) fn();
}

export function isUmaLiveActive(): boolean {
  return umaLiveActive;
}

export function subscribeUmaLiveActive(listener: () => void): () => void {
  activeListeners.add(listener);
  return () => activeListeners.delete(listener);
}

export function umaLiveVoiceStateVersion(): number {
  return stateVersion;
}

export function subscribeUmaLiveVoiceState(listener: () => void): () => void {
  voiceStateListeners.add(listener);
  return () => voiceStateListeners.delete(listener);
}

export function registerChatVoiceControls(controls: ChatVoiceBridgeControls | null): void {
  chatVoiceControls = controls;
  notifyUmaLiveVoiceState();
  if (controls && pendingAutoStart && umaLiveActive) {
    pendingAutoStart = false;
    if (!controls.isVoiceActive()) {
      controls.open();
    } else if (controls.isMuted()) {
      controls.toggleMute();
    }
  }
}

/** Marks Uma Live active/inactive (suppresses duplicate 3D VRM immediately before stage audio attaches). */
export function setUmaLiveActive(active: boolean): void {
  if (umaLiveActive === active) return;
  umaLiveActive = active;
  emitActive();
  notifyUmaLiveVoiceState();
}

/**
 * Registers the hang.live / MoQ decoded audio tap (`LiveMoqAudioEngine.openDecodedCapture`)
 * so `VoiceButton` / `Dictation` consumes decoded MoQ audio instead of opening a raw STT mic.
 */
export function registerLiveDecodedAudioCapture(open: OpenCapture | null): void {
  liveDecodedAudioOpen = open;
  notifyUmaLiveVoiceState();
}

/** True when Live's MoQ/hang.live decoded audio pipeline is active and ready to feed Uma. */
export function hasLiveDecodedAudioSource(): boolean {
  return liveDecodedAudioOpen !== null;
}

/** Subscribes to decoded 16 kHz PCM samples from Live's MoQ/hang.live audio decoder. */
export function openUmaLiveDecodedAudio(onSamples: (samples: Float32Array) => void): Promise<Capture> {
  if (!liveDecodedAudioOpen) {
    return Promise.reject(new Error("Live MoQ audio decoder is not active"));
  }
  return liveDecodedAudioOpen(onSamples);
}

/** Enters Uma Live mode: hides floating 3D VRM and auto-starts hands-free Uma voice. */
export function startUmaLiveVoice(): void {
  if (!umaLiveActive) {
    umaLiveActive = true;
    emitActive();
  }
  if (chatVoiceControls) {
    pendingAutoStart = false;
    if (!chatVoiceControls.isVoiceActive()) {
      chatVoiceControls.open();
    } else if (chatVoiceControls.isMuted()) {
      chatVoiceControls.toggleMute();
    }
  } else {
    pendingAutoStart = true;
  }
  notifyUmaLiveVoiceState();
}

/** Exits Uma Live mode: stops hands-free voice and restores normal Voice Mode behavior. */
export function stopUmaLiveVoice(): void {
  pendingAutoStart = false;
  if (umaLiveActive) {
    umaLiveActive = false;
    emitActive();
  }
  if (chatVoiceControls?.isVoiceActive()) {
    chatVoiceControls.end();
  }
  notifyUmaLiveVoiceState();
}

/** Toggles mute on the shared hands-free Uma voice mic during Uma Live. */
export function toggleUmaLiveMic(): void {
  if (!chatVoiceControls) return;
  if (!chatVoiceControls.isVoiceActive()) {
    chatVoiceControls.open();
  } else {
    chatVoiceControls.toggleMute();
  }
  notifyUmaLiveVoiceState();
}

/** True when Uma's hands-free voice mic is live and unmuted. */
export function isUmaLiveMicOn(): boolean {
  if (!chatVoiceControls) return false;
  return chatVoiceControls.isVoiceActive() && !chatVoiceControls.isMuted();
}

/** Current live microphone amplitude (`0..1`) from VoiceButton's single capture stream. */
export function readUmaLiveMicLevel(): number {
  return chatVoiceControls ? chatVoiceControls.micLevel() : 0;
}

/** Registers the live screen/window/camera frame capturer owned by `WatchmanLiveStage`. */
export function registerLiveVisionProvider(provider: LiveVisionProvider | null): void {
  liveVisionProvider = provider;
}

/**
 * Captures the current live open-window/screen & camera frames for Uma Vision
 * immediately on each live turn — zero recording required.
 */
export async function captureUmaLiveVisionFrames(opts?: {
  includeWindowText?: boolean;
  timeoutMs?: number;
}): Promise<LiveVisionSnapshot | null> {
  if (!umaLiveActive || !liveVisionProvider) return null;
  const timeoutMs = opts?.timeoutMs ?? 2500;
  try {
    return await Promise.race([
      liveVisionProvider({ includeWindowText: opts?.includeWindowText }),
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), timeoutMs)),
    ]);
  } catch {
    return null;
  }
}

/** Resets bridge state between unit tests. */
export function resetUmaLiveVoiceBridgeForTests(): void {
  if (meetingAutoSaveTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(meetingAutoSaveTimer);
  }
  meetingAutoSaveTimer = null;
  meetingSession = null;
  meetingNoteSavedCount = 0;
  meetingLastSavedTitle = null;
  liveStageChatEntries = [];
  latestUmaStageBubble = null;
  umaLiveActive = false;
  chatVoiceControls = null;
  liveVisionProvider = null;
  liveDecodedAudioOpen = null;
  pendingAutoStart = false;
  stateVersion = 0;
  activeListeners.clear();
  voiceStateListeners.clear();
}

// ── Public Meeting Scribe, Silent / On-Demand Mode & Auto-Saved Watchman Notes ─

function scheduleMeetingNoteAutoSave(): void {
  if (typeof window === "undefined") return;
  if (meetingAutoSaveTimer !== null) window.clearTimeout(meetingAutoSaveTimer);
  meetingAutoSaveTimer = window.setTimeout(() => {
    meetingAutoSaveTimer = null;
    void saveUmaMeetingNoteNow({ ingestMemory: false });
  }, 4500);
}

export function initUmaLiveMeetingSession(opts: {
  roomId: string;
  title?: string;
  shareUrl?: string;
  hostLabel?: string;
}): void {
  if (meetingAutoSaveTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(meetingAutoSaveTimer);
    meetingAutoSaveTimer = null;
  }
  const host = opts.hostLabel?.trim() || "You";
  meetingSession = {
    noteId: `uma-meeting-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    roomId: opts.roomId,
    title: opts.title?.trim() || "Live Meeting",
    startedAt: Date.now(),
    mode: "talk",
    isPublic: false,
    shareUrl: opts.shareUrl,
    participants: [host],
    utterances: [],
  };
  meetingNoteSavedCount = 0;
  meetingLastSavedTitle = null;
  liveStageChatEntries = [];
  latestUmaStageBubble = null;
  notifyUmaLiveVoiceState();
}

export function getUmaMeetingVoiceMode(): UmaMeetingVoiceMode {
  return meetingSession?.mode ?? "talk";
}

export function setUmaMeetingVoiceMode(mode: UmaMeetingVoiceMode): void {
  if (!meetingSession) {
    initUmaLiveMeetingSession({ roomId: "uma-personal" });
  }
  if (!meetingSession || meetingSession.mode === mode) return;
  meetingSession.mode = mode;
  notifyUmaLiveVoiceState();
}

export function isUmaMeetingPublic(): boolean {
  return meetingSession?.isPublic === true;
}

export function enableUmaPublicMeeting(shareUrl?: string): void {
  if (!meetingSession) {
    initUmaLiveMeetingSession({ roomId: "uma-meeting", shareUrl });
  }
  if (!meetingSession) return;
  meetingSession.isPublic = true;
  if (shareUrl) meetingSession.shareUrl = shareUrl;
  // When sharing a public meeting link, default to "on_demand" (never interrupt guests unless asked)
  // while preserving "silent" if the host already chose Silent mode.
  if (meetingSession.mode === "talk") {
    meetingSession.mode = "on_demand";
  }
  notifyUmaLiveVoiceState();
}

export function getUmaMeetingTitle(): string {
  return meetingSession?.title ?? "Live Meeting";
}

export function setUmaMeetingTitle(title: string): void {
  if (!meetingSession) return;
  meetingSession.title = title.slice(0, 120);
  notifyUmaLiveVoiceState();
  if (meetingSession.utterances.length > 0) {
    scheduleMeetingNoteAutoSave();
  }
}

export function getUmaMeetingUtteranceCount(): number {
  return meetingSession?.utterances.length ?? 0;
}

export function getUmaMeetingNoteSavedStatus(): { count: number; title: string | null } {
  return { count: meetingNoteSavedCount, title: meetingLastSavedTitle };
}

export function recordUmaMeetingUtterance(speaker: string, text: string): void {
  const clean = text.trim();
  if (!clean) return;
  if (!meetingSession) {
    initUmaLiveMeetingSession({ roomId: "uma-meeting", hostLabel: speaker });
  }
  if (!meetingSession) return;
  const who = speaker.trim() || "Participant";
  if (!meetingSession.participants.includes(who)) {
    meetingSession.participants.push(who);
  }
  meetingSession.utterances.push({
    atMs: Date.now(),
    speaker: who,
    text: clean,
  });
  notifyUmaLiveVoiceState();
  scheduleMeetingNoteAutoSave();
}

export function getUmaMeetingPromptContext(): string {
  if (!meetingSession || meetingSession.utterances.length === 0) return "";
  return formatRecentMeetingContext(meetingSession);
}

/**
 * Records an ephemeral hang.live-style chat message typed inside the Live stage.
 * Stays ONLY inside the Live stage (never clutters main chat history) while making
 * it immediately readable by Uma on every Live turn and saved in Meeting Notes.
 */
export function recordUmaLiveStageChat(
  sender: string,
  text: string,
  senderKind: "local" | "uma" | "peer" = "local",
): LiveStageChatEntry | null {
  const clean = text.trim();
  if (!clean) return null;
  const entry: LiveStageChatEntry = {
    id: `live-chat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    atMs: Date.now(),
    sender: sender.trim() || "You",
    senderKind,
    text: clean,
  };
  liveStageChatEntries = [...liveStageChatEntries.slice(-39), entry];
  if (senderKind === "uma") {
    latestUmaStageBubble = { id: entry.id, text: clean, atMs: entry.atMs };
  }
  // Also record into the active meeting note so silent/public meetings capture typed chat points too!
  recordUmaMeetingUtterance(`${entry.sender} (live chat)`, clean);
  return entry;
}

/** Returns ephemeral Live-stage chat entries (cleared automatically when Live closes). */
export function getUmaLiveStageChatEntries(): readonly LiveStageChatEntry[] {
  return liveStageChatEntries;
}

/** Latest floating reply bubble for Uma's tile inside Live stage. */
export function getLatestUmaStageBubble(): { id: string; text: string; atMs: number } | null {
  return latestUmaStageBubble;
}

/** Updates Uma's floating live-stage bubble when Uma replies during Live. */
export function setUmaLiveStageBubble(text: string): void {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return;
  const snippet = clean.length > 140 ? `${clean.slice(0, 137)}…` : clean;
  latestUmaStageBubble = {
    id: `uma-bubble-${Date.now()}`,
    text: snippet,
    atMs: Date.now(),
  };
  notifyUmaLiveVoiceState();
}

/** Formats recent ephemeral Live-stage chat messages so Uma can read everything typed in Live. */
export function getUmaLiveStageChatContext(maxEntries = 15): string {
  const recent = liveStageChatEntries.slice(-maxEntries);
  if (recent.length === 0) return "";
  const lines = recent.map((e) => `- ${e.sender}: ${e.text}`);
  return [
    "EPHEMERAL LIVE STAGE CHAT (typed inside the Live room — you CAN read these messages directly):",
    ...lines,
  ].join("\n");
}

export async function saveUmaMeetingNoteNow(opts?: {
  ingestMemory?: boolean;
}): Promise<{ saved: boolean; title: string | null; utterances: number }> {
  if (meetingAutoSaveTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(meetingAutoSaveTimer);
    meetingAutoSaveTimer = null;
  }
  if (!meetingSession || meetingSession.utterances.length === 0) {
    return { saved: false, title: null, utterances: 0 };
  }
  const snap: LiveMeetingSessionState = {
    ...meetingSession,
    endedAt: Date.now(),
    participants: [...meetingSession.participants],
    utterances: [...meetingSession.utterances],
  };
  const res = await saveLiveMeetingToWatchmanNotes(snap, {
    ingestMemory: opts?.ingestMemory === true,
  });
  meetingNoteSavedCount = snap.utterances.length;
  meetingLastSavedTitle = res.title;
  notifyUmaLiveVoiceState();
  return {
    saved: Boolean(res.note),
    title: res.title,
    utterances: snap.utterances.length,
  };
}
