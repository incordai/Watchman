// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  newDefaultSession,
  type RuntimeMode,
} from "../../features/sessions/model/session";
import { worktreeFocus } from "../../features/source-control/model/worktreeFocus";
import { sameProjectPath } from "../../features/projects/model/recents";

/**
 * The session "New session" opens (`App.tsx` onNew): in the project the
 * sidebar shows, never the folder of whichever session or default was last
 * active, which could belong to another project (upstream MonoCode #896).
 * Session defaults can supply permissions, but the visible project owns cwd.
 */
export function newWorkspaceSession(
  project: string,
  runtimeMode?: RuntimeMode,
) {
  const focus = worktreeFocus(project);
  return {
    ...newDefaultSession(project, runtimeMode),
    ...(focus && !sameProjectPath(focus.path, project)
      ? { worktreeCwd: focus.path, branch: focus.branch ?? undefined }
      : {}),
  };
}
