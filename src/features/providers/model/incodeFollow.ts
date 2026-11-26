// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { HarnessId } from "../../sessions/model/session";

/*
 * INCODE FOLLOWS THE CLI THE OWNER WORKS WITH (the owner, 2026-11-27: Incode's tab said "Opus" on every job and in
 * Research, with no default of its own; "whatever the user selects, the same in Incode, else the available CLI").
 * With nothing chosen on Incode's own tab, a job runs on the CLI the owner works with (the active CLI) when Incode can
 * drive it and it is installed, else the first installed CLI Incode drives, on THAT CLI's choice for the job, as
 * Incode's model `<incode agent>::<model>`. The engine runs the same rule (Inmem `AgentModels::incode_model_for`,
 * `providers::incode::models::followed_clis`). Read by `settings/ui/AgentModelsSettings.tsx` (the job rows' labels)
 * and `chat/model/research.ts` (Research's default on Incode).
 */

/** The CLIs Incode drives, in the order it falls back to them, and Incode's own id for each. */
export const INCODE_DRIVES: Readonly<Partial<Record<HarnessId, string>>> = {
  claude: "claude-code",
  codex: "codex",
  antigravity: "antigravity",
};

const DRIVES_ORDER = Object.keys(INCODE_DRIVES) as HarnessId[];

/** The CLI Incode follows now, or `null` when Incode can drive none of the installed ones. Pure. */
export function incodeFollows(active: HarnessId | null, available: (cli: HarnessId) => boolean): HarnessId | null {
  if (active && INCODE_DRIVES[active] && available(active)) return active;
  return DRIVES_ORDER.find(available) ?? null;
}

/** Incode's model value for `cli`'s model `launchId` (`claude-code::claude-opus-5-5`), or `null` for a CLI it does not drive. */
export function incodeModelValue(cli: HarnessId, launchId: string): string | null {
  const agent = INCODE_DRIVES[cli];
  return agent ? `${agent}::${launchId}` : null;
}
