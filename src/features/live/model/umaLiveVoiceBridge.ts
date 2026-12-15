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

export interface ChatVoiceBridgeControls {
  open: () => void;
  end: () => void;
  toggleMute: () => void;
  isMuted: () => boolean;
  isVoiceActive: () => boolean;
  micLevel: () => number;
}

let umaLiveActive = false;
let chatVoiceControls: ChatVoiceBridgeControls | null = null;
let pendingAutoStart = false;
let stateVersion = 0;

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

/** Resets bridge state between unit tests. */
export function resetUmaLiveVoiceBridgeForTests(): void {
  umaLiveActive = false;
  chatVoiceControls = null;
  pendingAutoStart = false;
  stateVersion = 0;
  activeListeners.clear();
  voiceStateListeners.clear();
}
