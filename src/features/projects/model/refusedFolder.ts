// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { refusedProjectPlace } from "../../../platform/tauri/fs";
import { refusedPlace } from "./projectPlaces";

/**
 * Why `folder` can never be a project or a session's start folder, in words
 * the owner reads ("your Desktop folder"), or null. The text of the path first
 * (`projectPlaces.ts`), then the folder as the disk has it, so a link to the
 * Desktop is refused too (`project_places.rs`). Asked before a folder just
 * picked is added, and before the engine registers one. Where the app's own
 * side can't be asked (a test, a phone), the text of the path decides.
 */
export async function refusedFolder(folder: string): Promise<string | null> {
  const place = refusedPlace(folder);
  if (place) return place;
  try {
    return await refusedProjectPlace(folder);
  } catch {
    return null;
  }
}
