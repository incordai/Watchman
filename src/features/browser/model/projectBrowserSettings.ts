// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { pathKey } from "../../../shared/lib/paths";

/**
 * A project's Watchman Browser settings: whether an agent is handed a snapshot of the
 * project's dev server after it changes the UI ("Auto snapshot after UI changes",
 * `autoSnapshot.ts`), which file kinds are UI, and the dev server's address when it is
 * not a local one. Kept per project, in this window's storage, like the project's
 * provider settings; a project stores only what it changes.
 */

const KEY = "watchman.projectBrowserSettings.v1";

/** Fired on `window` when any project's browser settings change. */
export const PROJECT_BROWSER_CHANGE_EVENT = "watchman:project-browser-change";

/**
 * The file kinds (extensions) that are a project's user interface until it says
 * otherwise: markup, components of the common frontend frameworks, and styles.
 * `.ts` and `.js` are left out on purpose: they are as often a server or a tool.
 */
export const DEFAULT_UI_KINDS: readonly string[] = [
  "tsx",
  "jsx",
  "vue",
  "svelte",
  "astro",
  "html",
  "htm",
  "css",
  "scss",
  "sass",
  "less",
];

export type ProjectBrowserSettings = {
  /** Unset: on, which only matters while a tab shows the project's dev server. */
  autoSnapshot?: boolean;
  /** Extensions, lowercase, no dot. Unset: [`DEFAULT_UI_KINDS`]. */
  uiKinds?: string[];
  /** The dev server's address, when it is not on localhost. */
  devUrl?: string;
};

type Stored = Record<string, ProjectBrowserSettings>;

function readAll(): Stored {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Stored) : {};
  } catch {
    return {};
  }
}

function writeAll(all: Stored): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Only a convenience: the choice is not kept, and the default stands.
  }
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(PROJECT_BROWSER_CHANGE_EVENT));
}

/** A kind as stored: lowercase, no dot, letters and digits only. */
export function normalizeKind(kind: string): string | null {
  const cleaned = kind.trim().replace(/^\*?\./, "").toLowerCase();
  return /^[a-z0-9]{1,12}$/.test(cleaned) ? cleaned : null;
}

/** Kinds from the text a person types ("tsx, vue .css"), each once; bad ones left out. */
export function parseKinds(text: string): string[] {
  const kinds: string[] = [];
  for (const part of text.split(/[\s,;]+/)) {
    const kind = normalizeKind(part);
    if (kind && !kinds.includes(kind)) kinds.push(kind);
  }
  return kinds;
}

export function loadProjectBrowserSettings(project: string | undefined): ProjectBrowserSettings {
  if (!project) return {};
  return readAll()[pathKey(project)] ?? {};
}

/** The project's UI file kinds: its own, else the defaults. */
export function uiFileKinds(settings: ProjectBrowserSettings): string[] {
  const own = (settings.uiKinds ?? []).flatMap((kind) => normalizeKind(kind) ?? []);
  return own.length > 0 ? own : [...DEFAULT_UI_KINDS];
}

/** The project's own dev server address, or undefined: only an http(s) one counts. */
export function projectDevUrl(project: string | undefined): string | undefined {
  const url = loadProjectBrowserSettings(project).devUrl?.trim();
  return url && /^https?:\/\//i.test(url) ? url : undefined;
}

/** Changes one project's settings; what is left empty is not stored. */
export function updateProjectBrowserSettings(
  project: string,
  change: (current: ProjectBrowserSettings) => ProjectBrowserSettings,
): void {
  const key = pathKey(project);
  const all = { ...readAll() };
  const next = change(all[key] ?? {});
  const kept: ProjectBrowserSettings = {
    ...(next.autoSnapshot === undefined ? {} : { autoSnapshot: next.autoSnapshot }),
    ...(next.uiKinds && next.uiKinds.length > 0 ? { uiKinds: next.uiKinds } : {}),
    ...(next.devUrl?.trim() ? { devUrl: next.devUrl.trim() } : {}),
  };
  if (Object.keys(kept).length === 0) delete all[key];
  else all[key] = kept;
  writeAll(all);
}

export function subscribeProjectBrowserSettings(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const storage = (event: StorageEvent) => {
    if (event.key === KEY) listener();
  };
  window.addEventListener(PROJECT_BROWSER_CHANGE_EVENT, listener);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(PROJECT_BROWSER_CHANGE_EVENT, listener);
    window.removeEventListener("storage", storage);
  };
}
