// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  applyAccentColor,
  applyThemeTint,
  loadAccentColor,
  loadThemeHue,
  loadThemeSaturation,
  THEME_HUE_MAX,
  THEME_HUE_MIN,
  THEME_SATURATION_MAX,
  THEME_SATURATION_MIN,
} from "../../settings/model/appearance";
import { projectKey } from "../../../shared/lib/paths";

/*
 * A PROJECT'S OWN THEME COLOURS: an accent and a background tint (hue and
 * saturation) that replace the app's (Settings › Appearance) while that
 * project is open, so each project reads as itself at a glance. Set from the
 * project menu's Theme colours dialog (`ProjectThemeDialog.tsx`); "Use app
 * colours" clears them. Applied by `useProjectTheme.ts` whenever the open
 * project or its colours change. Kept on this machine, keyed by `projectKey`.
 */

const KEY = "watchman:project-themes";
export const PROJECT_THEME_CHANGED = "watchman:project-theme-changed";

export type ProjectTheme = {
  /** `#rrggbb`, or null for the app's accent. */
  accent: string | null;
  hue: number;
  saturation: number;
};

function read(): Record<string, Partial<ProjectTheme>> {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, Partial<ProjectTheme>>)
      : {};
  } catch {
    return {};
  }
}

function write(value: Record<string, Partial<ProjectTheme>>) {
  try {
    localStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    // private mode / quota
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PROJECT_THEME_CHANGED));
}

const clamp = (value: number, min: number, max: number) => Math.round(Math.min(max, Math.max(min, value)));

function validAccent(value: unknown): string | null {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null;
}

/**
 * The project's own colours, or null when it uses the app's. A stored theme
 * missing a part takes the app's value for it. Called by `useProjectTheme.ts`,
 * `ProjectThemeDialog.tsx` and `applyProjectTheme`; calls the app loaders.
 */
export function loadProjectTheme(project: string): ProjectTheme | null {
  if (!project) return null;
  const stored = read()[projectKey(project)];
  if (!stored || typeof stored !== "object") return null;
  return {
    accent: validAccent(stored.accent),
    hue:
      typeof stored.hue === "number" && Number.isFinite(stored.hue)
        ? clamp(stored.hue, THEME_HUE_MIN, THEME_HUE_MAX)
        : loadThemeHue(),
    saturation:
      typeof stored.saturation === "number" && Number.isFinite(stored.saturation)
        ? clamp(stored.saturation, THEME_SATURATION_MIN, THEME_SATURATION_MAX)
        : loadThemeSaturation(),
  };
}

/**
 * Gives the project its own colours (the first change in the dialog), or
 * clears them with null ("Use app colours"), and announces the change.
 * Called by `ProjectThemeDialog.tsx`; calls `projectKey`.
 */
export function saveProjectTheme(project: string, theme: ProjectTheme | null): void {
  if (!project) return;
  const next = read();
  const key = projectKey(project);
  if (theme) {
    next[key] = {
      accent: validAccent(theme.accent),
      hue: clamp(theme.hue, THEME_HUE_MIN, THEME_HUE_MAX),
      saturation: clamp(theme.saturation, THEME_SATURATION_MIN, THEME_SATURATION_MAX),
    };
  } else {
    delete next[key];
  }
  write(next);
}

/**
 * Calls `onChange` when any project's colours change, here or in another
 * Watchman window. Called by `useProjectTheme.ts`; calls nothing.
 */
export function subscribeProjectTheme(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY) onChange();
  };
  window.addEventListener(PROJECT_THEME_CHANGED, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(PROJECT_THEME_CHANGED, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * Paints the open project's colours, or the app's when it has none (or no
 * project is open). Called by `useProjectTheme.ts`; calls `loadProjectTheme`,
 * `applyAccentColor` and `applyThemeTint`.
 */
export function applyProjectTheme(project: string | null): ProjectTheme | null {
  const theme = project ? loadProjectTheme(project) : null;
  applyAccentColor(theme?.accent ?? loadAccentColor());
  applyThemeTint(theme?.hue ?? loadThemeHue(), theme?.saturation ?? loadThemeSaturation());
  return theme;
}
