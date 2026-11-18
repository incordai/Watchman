// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { expect, it, vi } from "vitest";
import { reapWindow, setWindowReap } from "./windowReap";

it("shares a reap in flight and runs it again after it settles", async () => {
  let finish!: () => void;
  const reap = vi.fn(
    () => new Promise<void>((resolve) => (finish = resolve)),
  );
  setWindowReap(reap);

  // pagehide and beforeunload fire together: one reap, not two.
  const first = reapWindow();
  const second = reapWindow();
  expect(reap).toHaveBeenCalledTimes(1);
  finish();
  await Promise.all([first, second]);

  // An unload that did not happen must not stop the next one from saving.
  void reapWindow();
  expect(reap).toHaveBeenCalledTimes(2);
  finish();
});

it("never rejects, so a reload waiting on it always goes ahead", async () => {
  setWindowReap(() => Promise.reject(new Error("store down")));
  await expect(reapWindow()).resolves.toBeUndefined();
});
