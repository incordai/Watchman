// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";

/*
 * The folder chat runs Claude, Codex and agy in: an empty one of its own under
 * Watchman's app data (`chat_workspace.rs`), never a project or the home
 * folder, so a chat reply can't touch code. There is no fallback: if the folder
 * can't be had, the reply fails with the reason.
 */

let pending: Promise<string> | null = null;

export function chatWorkspaceDir(): Promise<string> {
  pending ??= invoke<string>("chat_workspace_dir").catch((reason: unknown) => {
    // Ask again next time; the cause (a file or link in the way) may be fixed.
    pending = null;
    throw reason;
  });
  return pending;
}
