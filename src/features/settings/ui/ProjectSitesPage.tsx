// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useMemo } from "react";
import { loadRecents } from "../../projects/model/recents";
import { projectSiteHost } from "../../projects/model/projectSiteRun";
import { ProjectSitePanel } from "../../projects/ui/ProjectSitePanel";

/**
 * Settings › Project sites (project links, phase 1): one small glass panel per project, to run its website, open it by
 * a link named after the project, and open it on a phone on the same Wi-Fi. The terminal, files and browser come from
 * the window (`app/hooks/useProjectSiteHost.ts`).
 */
export function ProjectSitesPage() {
  const projects = useMemo(() => loadRecents(), []);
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
    <div data-project-sites className="flex max-w-xl flex-col gap-3">
      {projects.map((project) => (
        <ProjectSitePanel key={project.path} folder={project.path} host={host} />
      ))}
    </div>
  );
}
