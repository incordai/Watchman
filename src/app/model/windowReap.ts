// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * The reap (save the window, stop its agents) for the state this window last
 * showed. `App` registers it and it outlives `App`: a render crash unmounts
 * `App` and its unload listeners with it, and the error screen still has to
 * leave nothing running when the window reloads or closes.
 */
let lastReap: (() => Promise<void>) | null = null;
let reaping: Promise<void> | null = null;

export function setWindowReap(reap: () => Promise<void>) {
  lastReap = reap;
  reaping = null;
}

/**
 * Runs the last registered reap. Calls while one is in flight (pagehide and
 * beforeunload fire together) share it; a later call runs it again.
 */
export function reapWindow(): Promise<void> {
  if (!lastReap) return Promise.resolve();
  reaping ??= lastReap()
    .catch(() => undefined)
    .finally(() => {
      reaping = null;
    });
  return reaping;
}
