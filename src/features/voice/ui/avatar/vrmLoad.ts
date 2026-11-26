// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { VRM } from "@pixiv/three-vrm";
import { listDir, readBinaryFile } from "../../../../platform/tauri/fs";
import { scanAvatarFolder, withBundledClips } from "../../model/avatar";
import { logLoadFailed } from "./clipLog";
import { parseCharacter, parseClip, type LoadedClip } from "./vrmParse";

export type { LoadedClip } from "./vrmParse";

/** A file's bytes as one whole ArrayBuffer, copied only when the read gave a view into a larger one. */
export async function bytesOf(path: string): Promise<ArrayBuffer> {
  const bytes = await readBinaryFile(path);
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? (bytes.buffer as ArrayBuffer)
    : (bytes.slice().buffer as ArrayBuffer);
}

/**
 * The .vrm at `path`, ready to draw (vrmParse.ts `parseCharacter`, which the whiteboard's character uses too).
 * Called by `loadStage` (VrmAvatar.tsx); calls `readBinaryFile` (through `bytesOf`), `parseCharacter`.
 */
export async function loadCharacter(path: string): Promise<VRM> {
  return parseCharacter(await bytesOf(path));
}

/**
 * The .vrma at `path` as a clip for `vrm` (vrmParse.ts `parseClip`); null when the file holds no animation.
 * Called by `createClipCache`; calls `bytesOf`, `parseClip`.
 */
async function loadClip(path: string, vrm: VRM): Promise<LoadedClip | null> {
  return parseClip(await bytesOf(path), vrm);
}

/**
 * Every .vrma in the owner's folders and added files, once each, then the bundled ones (model/avatar.ts `withBundledClips`).
 * Called by `loadStage` (VrmAvatar.tsx); calls `scanAvatarFolder`, `withBundledClips`.
 */
export async function findClips(folders: string[], files: string[], bundled: string[]): Promise<string[]> {
  const found = await Promise.all(folders.map((folder) => scanAvatarFolder(folder, listDir)));
  return withBundledClips([...found.flat(), ...files], bundled);
}

/**
 * Each clip loaded once, on first ask; a clip that fails to load is null.
 * Called by `mountStage` (VrmAvatar.tsx); its `at` by `createClipPlayer` and
 * `loadClips`, its `clear` by `disposeStage`; calls `loadClip`.
 */
export function createClipCache() {
  const loaded = new Map<string, Promise<LoadedClip | null>>();
  return {
    at(path: string, model: VRM): Promise<LoadedClip | null> {
      if (!loaded.has(path)) {
        loaded.set(
          path,
          loadClip(path, model)
            .then((clip) => {
              if (!clip) logLoadFailed("clip", path, "it holds no animation");
              return clip;
            })
            .catch((error: unknown) => {
              // The character plays the clips that did load; the log says which one did not and why.
              logLoadFailed("clip", path, error);
              return null;
            }),
        );
      }
      return loaded.get(path)!;
    },
    clear() {
      loaded.clear();
    },
  };
}

export type ClipCache = ReturnType<typeof createClipCache>;
