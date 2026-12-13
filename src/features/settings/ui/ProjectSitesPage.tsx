// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useMemo } from "react";
import { loadRecents, type RecentProject } from "../../projects/model/recents";
import { projectSiteHost } from "../../projects/model/projectSiteRun";
import { ProjectSitePanel } from "../../projects/ui/ProjectSitePanel";

/**
 * Settings › Project sites (project links, phase 1): two glass panels side-by-side filling the page, to run each
 * project's website, open it by a link named after the project, and open it on a phone on the same Wi-Fi. The
 * terminal, files and browser come from the window (`app/hooks/useProjectSiteHost.ts`).
 */
export function ProjectSitesPage({
  recents,
  onOpenSecrets,
}: {
  recents?: RecentProject[];
  onOpenSecrets?: (folder: string) => void;
} = {}) {
  const projects = useMemo(
    () => (recents && recents.length > 0 ? recents : loadRecents()),
    [recents],
  );
  const host = projectSiteHost();
  if (!host) {
    return (
      <p data-project-sites-empty className="text-[13px] text-content/65">
        Project sites run in the Watchman app on your computer. Open Watchman there to start one.
      </p>
    );
  }
  if (projects.length === 0) {
    return (
      <p data-project-sites-empty className="text-[13px] text-content/65">
        Open a project first. Its site will be listed here.
      </p>
    );
  }
  return (
    <div
      data-project-sites
      className="grid w-full min-w-0 grid-cols-1 gap-4 @min-[700px]/settings:grid-cols-2"
    >
      {projects.map((project) => (
        <ProjectSitePanel
          key={project.path}
          folder={project.path}
          host={host}
          onOpenSecrets={onOpenSecrets}
        />
      ))}
    </div>
  );
}
