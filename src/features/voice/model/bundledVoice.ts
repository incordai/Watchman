// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { resolveResource } from "@tauri-apps/api/path";
import { listDir, type FsEntry } from "../../../platform/tauri/fs";
import { isWebClient } from "../../../platform/web/mode";
import { isClipFile } from "./avatar";

/*
 * The character and clips Watchman ships, so voice mode works out of the box
 * (the owner, 2026-10-31): one character, Kira (Incord's own, by Ravikash /
 * Incord, since 2026-11-19; Rin before her is now a gallery download), and the
 * owner's own clips, the ones model/gestures.ts names. They are the installer's resources
 * (src-tauri/resources/voice/, mapped to `voice/` by tauri.conf.json's
 * bundle.resources, with LICENSES.md beside them), found through Tauri's
 * resource path, never a written-down folder, on every OS alike.
 *
 * Read by model/avatar.ts `voiceSources` (through ui/avatar/VoiceAvatar.tsx
 * `useVroidCharacter`) and by ui/VoiceAvatarSetting.tsx, which offer them
 * beside the owner's own folders and files and the characters downloaded in
 * Settings › Voice (model/characterDownloads.ts).
 */

/** Where the bundled character and clips are, under the app's resources. */
export const BUNDLED_CHARACTER = "voice/kira.vrm";
export const BUNDLED_CLIPS = "voice/clips";
/** What the bundled character is called in Settings › Voice. */
export const BUNDLED_CHARACTER_LABEL = "Kira (built in)";

export const BUNDLED_SOUNDS = "voice/sounds";
/** The props the owner's pack clips hold in a hand or on the lap (ui/avatar/vrmProps.ts): the laptop and the phone. */
export const BUNDLED_PROPS = "voice/props";

export type BundledVoice = {
  /** The bundled .vrm, as a path on this computer. */
  character: string;
  /** The bundled .vrma clips, as paths, sorted. */
  clips: string[];
  /**
   * The bundled recorded sounds (the laughs), as paths, sorted. Nothing plays them since
   * model/clipSounds.ts says plain sentences (the owner, 2026-11-07); kept for the emotion work.
   */
  sounds: string[];
  /** The bundled .glb props, as paths, sorted (ui/avatar/vrmProps.ts). */
  props: string[];
};

/** A recorded sound the app can play. */
export const isSoundFile = (path: string) => /\.(mp3|wav|ogg)$/i.test(path);

/**
 * The bundled character and clips, as paths: `resolve` turns a resource's
 * name into its path (Tauri's `resolveResource`), `list` reads a folder. A
 * clips folder that can't be read gives no clips; the character still stands.
 */
export async function findBundledVoice(
  resolve: (resource: string) => Promise<string>,
  list: (path: string) => Promise<FsEntry[]>,
): Promise<BundledVoice> {
  const [character, folder, soundFolder, propFolder] = await Promise.all([
    resolve(BUNDLED_CHARACTER),
    resolve(BUNDLED_CLIPS),
    resolve(BUNDLED_SOUNDS),
    resolve(BUNDLED_PROPS),
  ]);
  // A folder that can't be read gives nothing: no clips, the character stands; no sounds, it laughs silently.
  const files = async (dir: string, keep: (path: string) => boolean) => {
    try {
      return (await list(dir))
        .filter((entry) => !entry.isDir && keep(entry.path))
        .map((entry) => entry.path)
        .sort();
    } catch {
      return [];
    }
  };
  const [clips, sounds, props] = await Promise.all([
    files(folder, isClipFile),
    files(soundFolder, isSoundFile),
    files(propFolder, (path) => /\.glb$/i.test(path)),
  ]);
  return { character, clips, sounds, props };
}

let found: Promise<BundledVoice | null> | null = null;

/** The bundled voice, looked up once per window; null in the phone and browser app, or if it can't be found. */
export function bundledVoice(): Promise<BundledVoice | null> {
  if (isWebClient()) return Promise.resolve(null);
  found ??= findBundledVoice(resolveResource, listDir).catch(() => null);
  return found;
}

/**
 * The bundled voice and whether it is still being looked for: `voice` null with
 * `looking` false means there is none, so the two moments can look different
 * (ui/avatar/VoiceAvatar.tsx: a loading circle, then the blob only if none).
 */
export function useBundledVoiceLookup(): { looking: boolean; voice: BundledVoice | null } {
  const [lookup, setLookup] = useState<{ looking: boolean; voice: BundledVoice | null }>({ looking: true, voice: null });
  useEffect(() => {
    let live = true;
    void bundledVoice().then((voice) => {
      if (live) setLookup({ looking: false, voice });
    });
    return () => {
      live = false;
    };
  }, []);
  return lookup;
}

/** The bundled voice, once it is found; null until then. */
export function useBundledVoice(): BundledVoice | null {
  return useBundledVoiceLookup().voice;
}
