// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Which page the owner is currently looking at, for the voice character and
 * per-page audio queueing:
 *   - "chat"             the Chat page
 *   - "station:<id>"     a specific Station coding session
 *   - "station"          Station with no active session id yet
 *   - "other"            any other page (Settings, Design, Inbox, Notes, Memory,
 *                        Network, Automations, Search, Spaces) — always silent
 *   - null               unmanaged (tests running voice modules without the shell)
 *
 * Switching pages immediately pauses playback for the page left behind, keeps
 * its pending/pre-recorded audio in its own queue, and lets hands-free follow
 * between Chat and Station while staying silent on every other page.
 */

export type VoiceScope = "chat" | "station" | `station:${string}` | "other";
export type ActiveVoiceSurface = VoiceScope | null;

export const CHAT_VOICE_SCOPE: VoiceScope = "chat";
export const OTHER_VOICE_SCOPE: VoiceScope = "other";

export function sessionVoiceScope(sessionId?: string | null): VoiceScope {
  return sessionId ? `station:${sessionId}` : "station";
}

export function isConversationSurface(surface: ActiveVoiceSurface): surface is Exclude<VoiceScope, "other"> {
  return surface === "chat" || surface === "station" || (typeof surface === "string" && surface.startsWith("station:"));
}

let activeSurface: ActiveVoiceSurface = null;
const listeners = new Set<(next: ActiveVoiceSurface, previous: ActiveVoiceSurface) => void>();

export const activeVoiceSurface = (): ActiveVoiceSurface => activeSurface;

export const isVoiceSurfaceManaged = (): boolean => activeSurface !== null;

export const isVoiceSurfaceSilent = (): boolean => activeSurface === OTHER_VOICE_SCOPE;

export function isVoiceScopeVisible(scope: VoiceScope): boolean {
  if (activeSurface === null) return true;
  if (activeSurface === OTHER_VOICE_SCOPE) return false;
  return activeSurface === scope;
}

export function setActiveVoiceSurface(next: ActiveVoiceSurface): void {
  if (next === activeSurface) return;
  const previous = activeSurface;
  activeSurface = next;
  for (const listener of listeners) listener(next, previous);
}

export function subscribeActiveVoiceSurface(
  listener: (next: ActiveVoiceSurface, previous: ActiveVoiceSurface) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetVoiceSurfaceForTests(): void {
  activeSurface = null;
}
