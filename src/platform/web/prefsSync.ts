// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Live bidirectional desktop <-> mobile preferences sync.
 *
 * Desktop settings backed by `localStorage` (Agents, Design Studio models,
 * Research, Spaces/DNA, Providers defaults, Privacy mask, Appearance) are
 * mirrored through `synced_prefs_get_all` / `synced_prefs_set` and the live
 * `watchman:prefs-changed` runtime event (`runtime/mobile_settings.rs`).
 *
 * Device-local auth tokens, window geometry, and UI chrome stay strictly local.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isWebClient } from "./mode";

export const PREFS_CHANGED_EVENT = "watchman:prefs-changed";

const SYNCED_EXACT_KEYS = new Set<string>([
  // Privacy & display
  "watchman.maskPrivate",
  "watchman.showRemainingUsage",
  "watchman.pacedReveal",
  "watchman.readAttachmentsLocally",
  // Appearance & general
  "watchman.colorScheme",
  "watchman.accentColor",
  "watchman.themeHue",
  "watchman.themeSaturation",
  "watchman.themeDarkLightness",
  "watchman.transcriptLayout",
  "watchman.transcriptAnchor",
  "watchman.backgroundDots",
  "watchman.changesView",
  "watchman.showExcludedFiles",
  "watchman.uiScale",
  "watchman.sounds",
  "watchman.liveAgentsEnabled",
  "watchman.autoWorktree",
  "watchman.cleanFinishedWorktrees",
  "watchman.diffViewer",
  "watchman.claudeHooks",
  // Agents & orchestrator
  "watchman.heartbeatMinutes",
  "watchman.roadmapContinuation",
  "watchman.agentQuestionPopups",
  "watchman.orchestratorRoles",
  "watchman.subagents",
  // Design Studio, Research & Spaces/DNA
  "watchman.designModels.v1",
  "watchman.research",
  "watchman.spaces.v1",
  // Providers & active CLI defaults
  "watchman.activeCli",
  "watchman.activeModel",
  "watchman.providerAccounts.v1",
  "watchman.providerAccountSelections.v1",
  "watchman.providerDefaultAccounts.v1",
  "watchman.slotProviderAccounts.v1",
]);

const SYNCED_PREFIXES = [
  "watchman.defaultModel.",
  "watchman.defaultEffort.",
  "watchman.projectProviders.",
];

const KEY_CUSTOM_EVENTS: Record<string, string[]> = {
  "watchman.maskPrivate": ["watchman:maskemailschange"],
  "watchman.showRemainingUsage": ["watchman:showremainingusagechange"],
  "watchman.pacedReveal": ["watchman:pacedrevealchange"],
  "watchman.readAttachmentsLocally": ["watchman:readattachmentslocallychange"],
  "watchman.heartbeatMinutes": ["watchman:agent-settings-change"],
  "watchman.roadmapContinuation": ["watchman:agent-settings-change"],
  "watchman.agentQuestionPopups": ["watchman:agent-settings-change"],
  "watchman.research": ["watchman:research-settings-change"],
  "watchman.designModels.v1": ["watchman:design-models-change"],
  "watchman.spaces.v1": ["watchman:spaces-change"],
};

export function isSyncedPrefKey(key: string): boolean {
  if (SYNCED_EXACT_KEYS.has(key)) return true;
  return SYNCED_PREFIXES.some((prefix) => key.startsWith(prefix));
}

type PrefsChangedPayload = {
  entries?: Record<string, string | null>;
  origin?: string;
};

let initialized = false;
let applyingRemote = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let pendingOutgoing: Record<string, string | null> = {};
const ownOrigin = `prefs-${Math.random().toString(36).slice(2, 10)}`;

function notifyKeyChanged(key: string, newValue: string | null, oldValue: string | null): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(
      new StorageEvent("storage", {
        key,
        newValue,
        oldValue,
        storageArea: window.localStorage,
      }),
    );
  } catch {
    // Some headless/test environments construct StorageEvent strictly.
    window.dispatchEvent(new Event("storage"));
  }
  const extra = KEY_CUSTOM_EVENTS[key];
  if (extra) {
    for (const eventName of extra) {
      window.dispatchEvent(new Event(eventName));
    }
  }
}

export function applyRemotePrefs(entries: Record<string, string | null>): number {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") return 0;
  let changed = 0;
  applyingRemote = true;
  try {
    for (const [key, value] of Object.entries(entries)) {
      if (!isSyncedPrefKey(key)) continue;
      const prev = window.localStorage.getItem(key);
      if (value === null) {
        if (prev !== null) {
          window.localStorage.removeItem(key);
          notifyKeyChanged(key, null, prev);
          changed += 1;
        }
      } else if (prev !== value) {
        window.localStorage.setItem(key, value);
        notifyKeyChanged(key, value, prev);
        changed += 1;
      }
    }
  } catch {
    // Private browsing or quota limits.
  } finally {
    applyingRemote = false;
  }
  return changed;
}

function flushOutgoing(): void {
  flushTimer = null;
  const entries = pendingOutgoing;
  pendingOutgoing = {};
  if (Object.keys(entries).length === 0) return;
  void invoke("synced_prefs_set", { entries, origin: ownOrigin }).catch(() => undefined);
}

function queueOutgoing(key: string, value: string | null): void {
  if (applyingRemote || !isSyncedPrefKey(key)) return;
  pendingOutgoing[key] = value;
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = setTimeout(flushOutgoing, 120);
}

function hookLocalStorageWrites(): void {
  if (typeof window === "undefined" || typeof Storage === "undefined") return;
  const proto = Storage.prototype;
  const origSet = proto.setItem;
  const origRemove = proto.removeItem;
  proto.setItem = function patchedSetItem(key: string, value: string) {
    origSet.call(this, key, value);
    if (this === window.localStorage) {
      queueOutgoing(String(key), String(value));
    }
  };
  proto.removeItem = function patchedRemoveItem(key: string) {
    origRemove.call(this, key);
    if (this === window.localStorage) {
      queueOutgoing(String(key), null);
    }
  };
}

function collectLocalSyncedSnapshot(): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") return out;
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || !isSyncedPrefKey(key)) continue;
      const val = window.localStorage.getItem(key);
      if (val !== null) out[key] = val;
    }
  } catch {
    // Ignore restricted storage.
  }
  return out;
}

/**
 * Starts desktop <-> mobile preference syncing. Safe to call once on startup
 * (after `whenSignedIn()` on web). Fails silently against older desktops that
 * do not yet serve `prefs.getAll`.
 */
export async function initPrefsSync(): Promise<void> {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  hookLocalStorageWrites();

  try {
    const remote = await invoke<Record<string, string>>("synced_prefs_get_all");
    if (remote && typeof remote === "object") {
      if (isWebClient()) {
        // Mobile hydrates its settings directly from the desktop's store.
        applyRemotePrefs(remote);
      } else {
        // Desktop seeds any synced keys that don't exist yet in synced-prefs.json,
        // and applies any keys written while desktop was closed.
        const local = collectLocalSyncedSnapshot();
        const seed: Record<string, string> = {};
        for (const [k, v] of Object.entries(local)) {
          if (!(k in remote)) seed[k] = v;
        }
        const incoming: Record<string, string> = {};
        for (const [k, v] of Object.entries(remote)) {
          if (!(k in local)) incoming[k] = v;
        }
        if (Object.keys(incoming).length > 0) applyRemotePrefs(incoming);
        if (Object.keys(seed).length > 0) {
          void invoke("synced_prefs_set", { entries: seed, origin: ownOrigin }).catch(() => undefined);
        }
      }
    }
  } catch {
    // Older desktop without prefs.getAll — stay silent and local.
  }

  try {
    await listen<PrefsChangedPayload>(PREFS_CHANGED_EVENT, (event) => {
      const payload = event.payload;
      if (!payload || payload.origin === ownOrigin || !payload.entries) return;
      applyRemotePrefs(payload.entries);
    });
  } catch {
    // Event bridge unavailable in isolated tests.
  }
}

export function resetPrefsSyncForTests(): void {
  initialized = false;
  applyingRemote = false;
  pendingOutgoing = {};
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
}
