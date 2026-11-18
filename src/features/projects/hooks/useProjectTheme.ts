// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect } from "react";
import { looksLikeProject } from "../model/recents";
import { applyProjectTheme, subscribeProjectTheme } from "../model/projectTheme";

/**
 * Keeps the window in the open project's own colours (`projectTheme.ts`):
 * painted when the project changes, when its colours change (here or in
 * another window), and back to the app's when no project is open. Called by
 * `App.tsx` Workspace with its `projectCwd`; calls `applyProjectTheme` and
 * `subscribeProjectTheme`.
 */
export function useProjectTheme(projectCwd: string): void {
  useEffect(() => {
    const project = looksLikeProject(projectCwd) ? projectCwd : null;
    const paint = () => {
      applyProjectTheme(project);
    };
    paint();
    return subscribeProjectTheme(paint);
  }, [projectCwd]);
}
