// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
import { syncIncodeKeysAtStart } from "./providerKeys";

afterEach(() => {
  vi.useRealTimers();
});

// The owner, 2026-11-26: the jobs run on Z.ai, OpenRouter, the Anthropic API or Manthan through Incode, with Watchman
// closed too, so Incode's keys are copied into the engine at start; the engine may still be starting.
describe("Incode's keys at start", () => {
  it("copies them once when the engine answers", async () => {
    const sync = vi.fn(async () => undefined);
    const log = vi.fn();
    syncIncodeKeysAtStart(sync, log);
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
    expect(log).not.toHaveBeenCalled();
  });

  it("tries again while the engine starts, and logs only the last failure", async () => {
    vi.useFakeTimers();
    const sync = vi.fn(async () => {
      throw new Error("engine away");
    });
    const log = vi.fn();
    syncIncodeKeysAtStart(sync, log, 3);
    await vi.advanceTimersByTimeAsync(0);
    expect(sync).toHaveBeenCalledTimes(1);
    expect(log).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sync).toHaveBeenCalledTimes(3);
    expect(log).toHaveBeenCalledWith("engine away");
  });
});
