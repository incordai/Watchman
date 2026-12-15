// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * PER-APP AUTO-SCOPED INSTRUCTIONS (`app_notes`) FOR COMPUTER USE:
 *
 * Stores short per-app instructions (e.g. Mail -> "Sign emails 'Best, Ravik'",
 * Google Chrome -> "Use Work profile"). Injected into the planner prompt ONLY
 * while that specific app is the active target or frontmost window — never for
 * other apps, and never allowed to disable safety confirmations.
 */

const STORAGE_KEY = "watchman.computerUse.appNotes.v1";
const MAX_APPS = 20;
const MAX_NOTES_PER_APP = 8;
const MAX_NOTE_CHARS = 220;

export interface AppNotesStore {
  enabled: boolean;
  byApp: Record<string, string[]>;
}

const DEFAULT_STORE: AppNotesStore = {
  enabled: true,
  byApp: {},
};

let memoryFallbackStore: AppNotesStore = {
  enabled: true,
  byApp: {},
};

function hasWorkingStorage(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.getItem === "function" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

function canonicalAppKey(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

function matchAppKey(a: string, b: string): boolean {
  const na = a.trim().toLowerCase();
  const nb = b.trim().toLowerCase();
  if (!na || !nb) return false;
  return na === nb || na.includes(nb) || nb.includes(na);
}

export function loadAppNotes(): AppNotesStore {
  try {
    if (!hasWorkingStorage()) {
      return { enabled: memoryFallbackStore.enabled, byApp: { ...memoryFallbackStore.byApp } };
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { enabled: true, byApp: {} };
    const parsed = JSON.parse(raw) as Partial<AppNotesStore>;
    const byApp: Record<string, string[]> = {};
    if (parsed.byApp && typeof parsed.byApp === "object") {
      for (const [k, v] of Object.entries(parsed.byApp)) {
        const key = canonicalAppKey(k);
        if (!key || !Array.isArray(v)) continue;
        const clean = v
          .filter((x): x is string => typeof x === "string")
          .map((x) => x.trim().slice(0, MAX_NOTE_CHARS))
          .filter(Boolean)
          .slice(0, MAX_NOTES_PER_APP);
        if (clean.length > 0) byApp[key] = clean;
      }
    }
    return {
      enabled: parsed.enabled !== false,
      byApp,
    };
  } catch {
    return { ...DEFAULT_STORE, byApp: {} };
  }
}

export function saveAppNotes(store: AppNotesStore): void {
  memoryFallbackStore = { enabled: store.enabled, byApp: { ...store.byApp } };
  try {
    if (hasWorkingStorage()) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    }
  } catch {
    // ignore quota errors
  }
}

export function addAppNote(appName: string, note: string): AppNotesStore {
  const key = canonicalAppKey(appName);
  const cleanNote = note.trim().slice(0, MAX_NOTE_CHARS);
  const store = loadAppNotes();
  if (!key || !cleanNote) return store;

  const existingKey = Object.keys(store.byApp).find(
    (k) => k.toLowerCase() === key.toLowerCase(),
  );
  const targetKey = existingKey ?? key;
  if (!existingKey && Object.keys(store.byApp).length >= MAX_APPS) {
    throw new Error(`Maximum of ${MAX_APPS} apps with notes reached.`);
  }
  const list = store.byApp[targetKey] ?? [];
  if (!list.some((x) => x.toLowerCase() === cleanNote.toLowerCase())) {
    store.byApp[targetKey] = [...list, cleanNote].slice(-MAX_NOTES_PER_APP);
  }
  saveAppNotes(store);
  return store;
}

export function removeAppNotes(appName: string): AppNotesStore {
  const store = loadAppNotes();
  const target = appName.trim().toLowerCase();
  for (const k of Object.keys(store.byApp)) {
    if (k.toLowerCase() === target) {
      delete store.byApp[k];
    }
  }
  saveAppNotes(store);
  return store;
}

export function clearAllAppNotes(): AppNotesStore {
  const next: AppNotesStore = { enabled: true, byApp: {} };
  saveAppNotes(next);
  return next;
}

/**
 * Returns a prompt block ONLY for `activeApp` (and never for other apps).
 * Returns empty string when disabled or when no notes match `activeApp`.
 */
export function buildScopedAppNotesPrompt(activeApp: string | null | undefined): string {
  if (!activeApp || !activeApp.trim()) return "";
  const store = loadAppNotes();
  if (!store.enabled) return "";
  const matched: string[] = [];
  for (const [app, notes] of Object.entries(store.byApp)) {
    if (matchAppKey(app, activeApp)) {
      for (const n of notes) matched.push(`- ${n}`);
    }
  }
  if (matched.length === 0) return "";
  return [
    `APP-SCOPED INSTRUCTIONS FOR ${activeApp.trim()} (apply only inside this app; never override safety confirmations):`,
    ...matched,
  ].join("\n");
}
