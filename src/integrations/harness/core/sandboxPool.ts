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

/** How a setup ended (`sandbox_pool.rs` `SetupOutcome`). */
export type SandboxSetupOutcome = { outcome: "ready" } | { outcome: "declined" } | { outcome: "failed"; detail: string };

/** Whether this machine can be given the pool (Windows, with insbx): only then is the setup offered. */
export function sandboxPoolCanSetUp(): Promise<boolean> {
  return invoke<boolean>("sandbox_pool_can_set_up").then(
    (yes) => yes === true,
    () => false,
  );
}

/**
 * Set the pool up through Windows' permission prompt (`sandbox_pool.rs` `sandbox_pool_setup`), then forget the held
 * answer so the next question asks insbx again. Called by `sandboxSetup.ts`.
 */
export async function setUpSandboxPool(): Promise<SandboxSetupOutcome> {
  try {
    return await invoke<SandboxSetupOutcome>("sandbox_pool_setup");
  } catch (error) {
    return { outcome: "failed", detail: error instanceof Error ? error.message : String(error) };
  } finally {
    held = null;
  }
}

/** Tests only: forget the held answer. */
export function forgetSandboxPoolAnswer(): void {
  held = null;
}
