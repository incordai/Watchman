// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { looksLikeProject } from "../../features/projects/model/recents";

/*
 * A phone with no project yet opens the desktop's most recently used one.
 *
 * A device's current project is the one it last opened, kept in its own
 * storage (`App.tsx` projectCwd, `lastProjectPath`). A newly paired phone has
 * none, so its workspace had no project: the top bar's menu and the footer's
 * session buttons opened the Projects panel instead of a session list
 * (`App.tsx` showWorkspaceDrawer), and the owner saw Android open on that
 * panel while the iPhone, which remembered a project, opened on its session
 * (2026-10-23). Now the phone takes the first of the desktop's projects,
 * which `projects.list` gives most recently used first (`runtime/methods.rs`),
 * exactly as if it had been tapped in the panel. Wired in `App.tsx`.
 */
export function firstProject(current: readonly string[], desktopFolders: readonly string[]): string | null {
  if (current.some((cwd) => looksLikeProject(cwd))) return null;
  return desktopFolders.find((folder) => looksLikeProject(folder)) ?? null;
}
