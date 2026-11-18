// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { sessionWorkCwd, type HarnessId } from "./session";
import { hasNativeCommands, type SkillCatalogContext } from "../../skills/model/skills";

type SkillWarmupSession = {
  id?: string;
  harness: HarnessId;
  cwd: string;
  worktreeCwd?: string;
};

export function nativeSkillContextForSession(
  session: SkillWarmupSession,
): SkillCatalogContext | null {
  if (!hasNativeCommands(session.harness)) return null;
  return {
    harness: session.harness,
    cwd: sessionWorkCwd(session),
    ...(session.id ? { sessionId: session.id } : {}),
  };
}
