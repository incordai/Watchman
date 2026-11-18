// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFlag, writeFlag } from "./storageFlags";

/*
 * THE AGENTS PAGE'S OWN SETTINGS (Settings › Agents, `settings/ui/AgentsSettings.tsx`; the owner,
 * 2026-11-15: every agent-related setting on one page of its own). These three are kept in the
 * desktop window's storage, where the agents run; the sub-agent limit is the engine's
 * (`subagentLimit.ts`), which stays its source of truth.
 *
 *   - the heartbeat's interval: how often Watchman checks each live session and nudges an idle one
 *     that has work left (`sessions/model/heartbeat.ts`, `app/hooks/useHeartbeat.ts`);
 *   - roadmap continuation: whether Watchman sends an agent on through the project's roadmap
 *     (`projects/model/roadmapFlow.ts` continueRoadmap, and the heartbeat's roadmap nudge);
 *   - agent questions as popup cards (`notifications/model/approvalToast.ts` approvalNotices,
 *     `app/model/replyAsks.ts`).
 *
 * Every change is said on `window` (AGENT_SETTINGS_CHANGE_EVENT), so a page and the workspace that
 * read them through `useSyncExternalStore` follow it at once.
 */

export const AGENT_SETTINGS_CHANGE_EVENT = "watchman:agent-settings-change";

const HEARTBEAT_KEY = "watchman.heartbeatMinutes";
const ROADMAP_CONTINUATION_KEY = "watchman.roadmapContinuation";
const QUESTION_POPUPS_KEY = "watchman.agentQuestionPopups";

/** Ten minutes unless the owner picks another (the owner, 2026-11-15). */
export const HEARTBEAT_DEFAULT_MINUTES = 10;

/** The intervals the page offers; 0 turns the heartbeat off. */
export const HEARTBEAT_CHOICES: readonly number[] = [0, 5, 10, 15, 20, 30, 60];

/** The longest interval a stored value may hold: a day. */
const HEARTBEAT_MAX_MINUTES = 24 * 60;

export const ROADMAP_CONTINUATION_DEFAULT = true;
export const QUESTION_POPUPS_DEFAULT = true;

function changed(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(AGENT_SETTINGS_CHANGE_EVENT));
}

/** The heartbeat's interval in whole minutes; 0 is off. A value that is not a whole minute count reads as the default. */
export function loadHeartbeatMinutes(): number {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(HEARTBEAT_KEY);
  } catch {
    return HEARTBEAT_DEFAULT_MINUTES;
  }
  if (raw == null || !/^\d+$/.test(raw.trim())) return HEARTBEAT_DEFAULT_MINUTES;
  const minutes = Number(raw.trim());
  return minutes <= HEARTBEAT_MAX_MINUTES ? minutes : HEARTBEAT_DEFAULT_MINUTES;
}

export function saveHeartbeatMinutes(minutes: number): void {
  const whole = Math.round(minutes);
  if (!Number.isFinite(whole) || whole < 0 || whole > HEARTBEAT_MAX_MINUTES) return;
  try {
    localStorage.setItem(HEARTBEAT_KEY, String(whole));
  } catch {
    // private mode / quota
  }
  changed();
}

export function loadRoadmapContinuation(): boolean {
  return readFlag(ROADMAP_CONTINUATION_KEY) ?? ROADMAP_CONTINUATION_DEFAULT;
}

export function saveRoadmapContinuation(on: boolean): void {
  writeFlag(ROADMAP_CONTINUATION_KEY, on);
  changed();
}

export function loadQuestionPopups(): boolean {
  return readFlag(QUESTION_POPUPS_KEY) ?? QUESTION_POPUPS_DEFAULT;
}

export function saveQuestionPopups(on: boolean): void {
  writeFlag(QUESTION_POPUPS_KEY, on);
  changed();
}

export function subscribeAgentSettings(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(AGENT_SETTINGS_CHANGE_EVENT, onStoreChange);
  return () => window.removeEventListener(AGENT_SETTINGS_CHANGE_EVENT, onStoreChange);
}

/** How the page names an interval. */
export function heartbeatLabel(minutes: number): string {
  if (minutes <= 0) return "Off";
  if (minutes === 60) return "1 hour";
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}
