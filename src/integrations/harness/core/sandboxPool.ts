// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";

/*
 * Whether this machine has our sandbox's run pool (`src-tauri/src/sandbox_pool.rs` `sandbox_pool_available`: Windows
 * with insbx and `insbx setup-windows --pool`). Asked by `antigravityCli.ts` before a worker's working turn in Supervised
 * or Auto, and by `antigravityAdapter.ts` `workRefusal` for the orchestrator's worker list. The answer costs an
 * `insbx check` run, so it is kept a minute; any failure is "no pool", which keeps the edit refused.
 */

const KEEP_MS = 60_000;
let held: { at: number; answer: Promise<boolean> } | null = null;

export function sandboxPoolAvailable(now = Date.now()): Promise<boolean> {
  if (held && now - held.at < KEEP_MS) return held.answer;
  const answer = invoke<boolean>("sandbox_pool_available").then(
    (yes) => yes === true,
    () => false,
  );
  held = { at: now, answer };
  return answer;
}

/** Tests only: forget the held answer. */
export function forgetSandboxPoolAnswer(): void {
  held = null;
}
