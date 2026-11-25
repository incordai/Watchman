// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  sandboxPoolCanSetUp,
  setUpSandboxPool,
  type SandboxSetupOutcome,
} from "../../../integrations/harness/core/sandboxPool";

/*
 * THE SANDBOX'S FIRST-USE QUESTION (the owner, 2026-11-25): agy's CLI never asks before an edit, so in Supervised or
 * Auto an orchestration worker on agy edits only inside our sandbox's run pool, and setting that pool up needs
 * administrator rights once. The first time agy would be left out of the workers for want of it, Watchman explains
 * and asks; "Set up" brings Windows' own permission prompt (`sandbox_pool.rs` `sandbox_pool_setup`). Declined (here or
 * at Windows' prompt): agy keeps planning, Codex and Claude take the edits, and the question is not asked again;
 * Settings › Agents › Sandbox has the button to set it up later.
 *
 * Asked by `orchestrationCatalog.ts` `discoverOrchestrationSettings`; shown by `ui/SandboxSetupCard.tsx` (placed in
 * `app/App.tsx`); the Settings button is `settings/ui/AgentsSettings.tsx` `SandboxSetting`.
 */

const DECLINED_KEY = "watchman.sandboxSetup.declined";

export type SandboxPromptState = { phase: "ask" } | { phase: "working" } | { phase: "failed"; detail: string } | null;

let state: SandboxPromptState = null;
let waiters: Array<(ready: boolean) => void> = [];
const listeners = new Set<() => void>();

function set(next: SandboxPromptState): void {
  state = next;
  listeners.forEach((listener) => listener());
}

/** The card's state, for `useSyncExternalStore`. */
export const sandboxPromptState = (): SandboxPromptState => state;

export function subscribeSandboxPrompt(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether the user said no to the setup (the card, or Windows' prompt). */
export function loadSandboxDeclined(): boolean {
  try {
    return window.localStorage.getItem(DECLINED_KEY) === "1";
  } catch {
    return false;
  }
}

function saveSandboxDeclined(declined: boolean): void {
  try {
    if (declined) window.localStorage.setItem(DECLINED_KEY, "1");
    else window.localStorage.removeItem(DECLINED_KEY);
  } catch {
    // Storage refused (a private window): the answer holds for this run only.
  }
}

function finish(ready: boolean): void {
  const done = waiters;
  waiters = [];
  set(null);
  done.forEach((resolve) => resolve(ready));
}

/**
 * Offer the setup, and resolve true once the pool is ready. False at once when the user already declined or this
 * machine cannot have the pool; a question already open is joined, never asked twice.
 */
export async function offerSandboxSetup(): Promise<boolean> {
  if (loadSandboxDeclined()) return false;
  if (state === null && !(await sandboxPoolCanSetUp())) return false;
  return new Promise<boolean>((resolve) => {
    waiters.push(resolve);
    if (state === null) set({ phase: "ask" });
  });
}

/** "Set up": Windows' permission prompt, then the outcome. A failure stays on the card until it is closed. */
export async function acceptSandboxSetup(): Promise<void> {
  set({ phase: "working" });
  const result = await setUpSandboxPool();
  if (result.outcome === "ready") {
    saveSandboxDeclined(false);
    finish(true);
  } else if (result.outcome === "declined") {
    saveSandboxDeclined(true);
    finish(false);
  } else {
    set({ phase: "failed", detail: result.detail });
  }
}

/** "Not now": agy keeps planning, and the question is not asked again. */
export function declineSandboxSetup(): void {
  saveSandboxDeclined(true);
  finish(false);
}

/** Closing the card after a failure: nothing is remembered, so the next orchestration asks again. */
export function closeSandboxSetup(): void {
  finish(false);
}

/** Settings › Agents › Sandbox: set up now, whatever was answered before. */
export async function setUpSandboxFromSettings(): Promise<SandboxSetupOutcome> {
  const result = await setUpSandboxPool();
  if (result.outcome === "ready") saveSandboxDeclined(false);
  return result;
}

/** Tests only. */
export function resetSandboxPrompt(): void {
  state = null;
  waiters = [];
}
