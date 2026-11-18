// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  fileLabel,
  isCharacterFile,
  isClipFile,
  type AvatarFile,
  type AvatarPreferences,
} from "../model/avatar";

/**
 * The select's choices: "none" first, then the files. A chosen file stays
 * offered even when its folder was taken off the list.
 * Called by `VoiceCharacterRow` (VoiceAvatarSetting.tsx); calls `fileLabel`.
 */
export function options(files: AvatarFile[], chosen: string, none: string) {
  const list = chosen && !files.some((file) => file.path === chosen) ? [...files, { path: chosen, label: fileLabel(chosen) }] : files;
  return [{ value: "", label: none }, ...list.map((file) => ({ value: file.path, label: file.label }))];
}

/**
 * The preferences with `picked` folders added, each once.
 * Called by `VoiceAvatarFilesRow`'s Add folder… (VoiceAvatarSetting.tsx); calls nothing.
 */
export function withFolders(prefs: AvatarPreferences, picked: string[]): AvatarPreferences {
  return { ...prefs, folders: [...new Set([...prefs.folders, ...picked])] };
}

/**
 * Of the picked files, the characters (.vrm) and clips (.vrma).
 * Called by `VoiceAvatarFilesRow`'s Add files… (VoiceAvatarSetting.tsx); calls
 * `isCharacterFile`, `isClipFile`.
 */
export function usableAvatarFiles(picked: string[]): string[] {
  return picked.filter((path) => isCharacterFile(path) || isClipFile(path));
}

/**
 * The preferences with `usable` files added, each once.
 * Called by `VoiceAvatarFilesRow`'s Add files… (VoiceAvatarSetting.tsx); calls nothing.
 */
export function withFiles(prefs: AvatarPreferences, usable: string[]): AvatarPreferences {
  return { ...prefs, files: [...new Set([...prefs.files, ...usable])] };
}

/**
 * The preferences without `path`, as a folder or a file.
 * Called by `VoiceAvatarFilesRow`'s remove buttons (VoiceAvatarSetting.tsx); calls nothing.
 */
export function withoutPath(prefs: AvatarPreferences, path: string): AvatarPreferences {
  return {
    ...prefs,
    folders: prefs.folders.filter((folder) => folder !== path),
    files: prefs.files.filter((file) => file !== path),
  };
}

/**
 * The "Your files" row's description, with how many animations there are in all.
 * Called by `VoiceAvatarFilesRow` (VoiceAvatarSetting.tsx); calls nothing.
 */
export function filesDescription(clipCount: number): string {
  return `Folders holding .vrm characters and .vrma animations (their subfolders too), or single files, added to the ones built in. Every animation plays on its own${
    clipCount ? ` (${clipCount} in all)` : ""
  }. Your files stay on this computer and are never uploaded; use characters whose licence lets you.`;
}

/**
 * The "Character" row's description, with the chosen character's credit when it needs one.
 * Called by `VoiceCharacterRow` (VoiceAvatarSetting.tsx); calls nothing.
 */
export function characterDescription(credit: string | null | undefined): string {
  return `Which character stands in voice mode: the one built in, one downloaded below, or one of yours.${
    credit ? ` Credit: ${credit}` : ""
  }`;
}
