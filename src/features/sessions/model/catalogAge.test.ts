// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CATALOG_MAX_AGE_MS,
  hasLiveCatalog,
  resetHarnessModelOverlays,
  setHarnessModels,
  type AgentModel,
} from "./models";

const model: AgentModel = { id: "codex:one", harness: "codex", name: "One", nativeId: "one" };

// A CLI gains models while Watchman stays open (the owner, 2026-11-06): the picker reads
// the list again once it is this old, and every other caller keeps the one it has.
describe("how long a live model list is trusted", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetHarnessModelOverlays();
  });

  it("is fresh until it passes the age, then is read again", () => {
    vi.useFakeTimers();
    expect(hasLiveCatalog("codex", CATALOG_MAX_AGE_MS)).toBe(false);
    setHarnessModels("codex", [model]);
    expect(hasLiveCatalog("codex", CATALOG_MAX_AGE_MS)).toBe(true);
    vi.advanceTimersByTime(CATALOG_MAX_AGE_MS - 1);
    expect(hasLiveCatalog("codex", CATALOG_MAX_AGE_MS)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(hasLiveCatalog("codex", CATALOG_MAX_AGE_MS)).toBe(false);
    setHarnessModels("codex", [model]);
    expect(hasLiveCatalog("codex", CATALOG_MAX_AGE_MS)).toBe(true);
  });

  it("asks nothing of a caller that gives no age", () => {
    vi.useFakeTimers();
    setHarnessModels("codex", [model]);
    vi.advanceTimersByTime(CATALOG_MAX_AGE_MS * 10);
    expect(hasLiveCatalog("codex")).toBe(true);
  });
});
