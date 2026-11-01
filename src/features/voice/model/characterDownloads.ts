import { invoke } from "@tauri-apps/api/core";
import { isWebClient } from "../../../platform/web/mode";

/*
 * The VRoid characters Settings › Voice offers as downloads, beside the one
 * Watchman ships (model/bundledVoice.ts): the character gallery, a
 * repository apart from Watchman as the pets' is (src-tauri/
 * character-gallery.json), whose catalog.json scripts/voice-characters.mjs
 * builds. The download, its size and SHA-256 check, and the deleting of a
 * file that doesn't match are in src-tauri/src/voice_characters.rs, with the
 * pet gallery's code (downloads.rs). A downloaded character is a .vrm in the
 * app's data folder, chosen like the owner's own (model/avatar.ts `character`).
 *
 * Shown by ui/VoiceCharacterDownloads.tsx, and offered in the Character
 * choice by ui/VoiceAvatarSetting.tsx; both read this one store.
 */

/** A character offered, as the gallery's catalog.json lists it, and its file once downloaded. */
export type OfferedCharacter = {
  id: string;
  label: string;
  /** The character's own name, from its VRM meta. */
  name: string;
  file: string;
  author: string;
  /** The licence, in a sentence. */
  licence: string;
  licenceUrl: string;
  /** The credit its licence asks to be shown, or null. */
  credit: string | null;
  sha256: string;
  bytes: number;
  /** The downloaded, checked file on this computer; null until downloaded. */
  path: string | null;
};

type Listed = { characters: OfferedCharacter[]; problems: string[]; galleryError: string | null };

export type CharacterStore = {
  /** Null until first read. */
  characters: OfferedCharacter[] | null;
  /** The character downloading or being removed now. */
  busy: string | null;
  /** Why the gallery could not be read (offline, say); the downloaded characters are listed still. */
  galleryError: string | null;
};

let state: CharacterStore = { characters: null, busy: null, galleryError: null };
const listeners = new Set<() => void>();

function set(next: Partial<CharacterStore>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

export const characterSnapshot = (): CharacterStore => state;

export function subscribeCharacters(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Reads the offered characters and which are downloaded. Files that no
 * longer matched the list were deleted on the way: their problems are
 * returned, for the caller to report.
 */
export async function refreshCharacters(): Promise<string[]> {
  if (isWebClient()) return [];
  const listed = await invoke<Listed>("voice_characters");
  set({ characters: listed.characters, galleryError: listed.galleryError });
  return listed.problems;
}

/** Runs `step` for `id` as the one busy character, then reads the list again. */
async function busyWith<T>(id: string, step: () => Promise<T>): Promise<T> {
  set({ busy: id });
  try {
    return await step();
  } finally {
    set({ busy: null });
    await refreshCharacters().catch(() => undefined);
  }
}

/** Downloads `id`, checked against the list (a file that doesn't match is deleted, and this fails); its path. */
export const downloadCharacter = (id: string): Promise<string> =>
  busyWith(id, () => invoke<string>("voice_character_install", { id }));

/** Deletes a downloaded character from this computer. */
export const removeCharacter = (id: string): Promise<void> => busyWith(id, () => invoke<void>("voice_character_remove", { id }));

/** The downloaded characters, as Character choices: their path and label. */
export function downloadedCharacters(characters: readonly OfferedCharacter[] | null): { path: string; label: string }[] {
  return (characters ?? []).flatMap((c) => (c.path ? [{ path: c.path, label: c.label }] : []));
}

/** The credit to show for the character at `path`, when its licence asks for one. */
export function creditFor(characters: readonly OfferedCharacter[] | null, path: string): string | null {
  return (characters ?? []).find((c) => c.path !== null && c.path === path)?.credit ?? null;
}
