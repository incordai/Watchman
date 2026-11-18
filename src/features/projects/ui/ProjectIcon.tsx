// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { projectKey, projectName } from "../../../shared/lib/paths";
import { projectLogoSrc } from "../model/projectLogos";
import { projectMascot } from "../model/projectMascots";
import { useProjectAppearance } from "../hooks/useProjectAppearance";
import {
  resolveTabGroupColor,
  resolveTabGroupLogo,
  resolveTabGroupMascot,
} from "../../workspace/model/tabGroups";
import { ProjectMascot } from "./ProjectMascot";

/**
 * THE PROJECT'S OWN ICON (the owner, 2026-11-15): its logo from project settings, or
 * else its mascot in its colour. The worktree tab and the session tab both show this,
 * never the AI's icon or Incord's. `active` makes the mascot hop while an agent works
 * (the worktree tab); the session tab leaves it still. A logo shows while idle; while
 * active the hopping mascot stands in, as the project rail does.
 */
export function ProjectIcon({
  projectPath,
  active = false,
  className = "size-3.5 shrink-0",
}: {
  projectPath: string;
  active?: boolean;
  className?: string;
}) {
  const appearance = useProjectAppearance();
  const key = projectKey(projectPath);
  const seed = projectName(projectPath);
  const src = projectLogoSrc(resolveTabGroupLogo(key, appearance.logos));
  const [failed, setFailed] = useState(false);
  // A replaced logo gets another try.
  useEffect(() => setFailed(false), [src]);
  const chosen = resolveTabGroupMascot(key, appearance.mascots);
  const mascot = projectMascot(seed, chosen);
  if (src && !failed && !active)
    return (
      <img
        data-project-icon={key}
        src={src}
        alt=""
        draggable={false}
        className={`rounded-sm object-cover ${className}`}
        onError={() => setFailed(true)}
      />
    );
  return (
    <span data-project-icon={key} data-mascot={mascot.name} className="inline-grid shrink-0 place-items-center">
      <ProjectMascot
        project={seed}
        name={chosen}
        color={resolveTabGroupColor(key, appearance.colors, appearance.customColors, seed)}
        active={active}
        className={className}
      />
    </span>
  );
}
