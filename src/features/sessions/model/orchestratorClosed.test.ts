// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isOrchestratorClosed,
  onOrchestratorClosed,
  resetOrchestratorClosed,
  setOrchestratorClosed,
  subscribeOrchestratorClosed,
} from "./orchestratorClosed";

afterEach(() => resetOrchestratorClosed());

// The owner, 2026-11-25: on by default, closed stays closed for its session; and App.tsx hears each close with its
// session, so that chat hands off and continues as a normal agent.
describe("the Orchestrator closed in a session", () => {
  it("is kept per session, and survives a reload of the store from storage", async () => {
    setOrchestratorClosed("s1", true);
    expect(isOrchestratorClosed("s1")).toBe(true);
    expect(isOrchestratorClosed("s2")).toBe(false);
    expect(JSON.parse(localStorage.getItem("watchman.orchestratorClosed") ?? "[]")).toEqual(["s1"]);
    setOrchestratorClosed("s1", false);
    expect(isOrchestratorClosed("s1")).toBe(false);
  });

  it("tells the closers which session was closed, once, and never on a reopen", () => {
    const closer = vi.fn();
    const changed = vi.fn();
    const stop = onOrchestratorClosed(closer);
    const unsubscribe = subscribeOrchestratorClosed(changed);
    setOrchestratorClosed("s1", true);
    setOrchestratorClosed("s1", true);
    setOrchestratorClosed("s1", false);
    expect(closer).toHaveBeenCalledTimes(1);
    expect(closer).toHaveBeenCalledWith("s1");
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
    unsubscribe();
    setOrchestratorClosed("s2", true);
    expect(closer).toHaveBeenCalledTimes(1);
  });
});
