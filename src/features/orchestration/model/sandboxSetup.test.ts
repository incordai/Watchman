// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../../../integrations/harness/core/sandboxPool", () => ({
  sandboxPoolCanSetUp: vi.fn(async () => true),
  setUpSandboxPool: vi.fn(async () => ({ outcome: "ready" })),
}));
import { sandboxPoolCanSetUp, setUpSandboxPool } from "../../../integrations/harness/core/sandboxPool";
import {
  acceptSandboxSetup,
  closeSandboxSetup,
  declineSandboxSetup,
  loadSandboxDeclined,
  offerSandboxSetup,
  resetSandboxPrompt,
  sandboxPromptState,
  setUpSandboxFromSettings,
} from "./sandboxSetup";

afterEach(() => {
  resetSandboxPrompt();
  window.localStorage.clear();
  vi.mocked(setUpSandboxPool).mockReset().mockResolvedValue({ outcome: "ready" });
  vi.mocked(sandboxPoolCanSetUp).mockReset().mockResolvedValue(true);
});

// The owner, 2026-11-25: the first time agy would be left out, Watchman explains and asks; Set up brings Windows'
// prompt; declined, agy keeps planning and the question is not asked again.
describe("the sandbox's first-use question", () => {
  it("asks once, and Set up resolves true when the pool is ready", async () => {
    const first = offerSandboxSetup();
    const second = offerSandboxSetup();
    await vi.waitFor(() => expect(sandboxPromptState()).toEqual({ phase: "ask" }));
    await acceptSandboxSetup();
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    expect(setUpSandboxPool).toHaveBeenCalledTimes(1);
    expect(sandboxPromptState()).toBeNull();
  });

  it("Not now resolves false and is remembered, so it is not asked again", async () => {
    const answer = offerSandboxSetup();
    await vi.waitFor(() => expect(sandboxPromptState()).not.toBeNull());
    declineSandboxSetup();
    await expect(answer).resolves.toBe(false);
    expect(loadSandboxDeclined()).toBe(true);
    await expect(offerSandboxSetup()).resolves.toBe(false);
    expect(sandboxPromptState()).toBeNull();
  });

  it("a No at Windows' prompt counts as declined", async () => {
    vi.mocked(setUpSandboxPool).mockResolvedValueOnce({ outcome: "declined" });
    const answer = offerSandboxSetup();
    await vi.waitFor(() => expect(sandboxPromptState()).not.toBeNull());
    await acceptSandboxSetup();
    await expect(answer).resolves.toBe(false);
    expect(loadSandboxDeclined()).toBe(true);
  });

  it("a failure stays on the card, and closing it remembers nothing", async () => {
    vi.mocked(setUpSandboxPool).mockResolvedValueOnce({ outcome: "failed", detail: "insbx missing" });
    const answer = offerSandboxSetup();
    await vi.waitFor(() => expect(sandboxPromptState()).not.toBeNull());
    await acceptSandboxSetup();
    expect(sandboxPromptState()).toEqual({ phase: "failed", detail: "insbx missing" });
    closeSandboxSetup();
    await expect(answer).resolves.toBe(false);
    expect(loadSandboxDeclined()).toBe(false);
  });

  it("is never asked on a machine that cannot have the pool", async () => {
    vi.mocked(sandboxPoolCanSetUp).mockResolvedValueOnce(false);
    await expect(offerSandboxSetup()).resolves.toBe(false);
    expect(sandboxPromptState()).toBeNull();
  });

  it("the Settings button sets up whatever was answered before, and a ready pool clears the No", async () => {
    window.localStorage.setItem("watchman.sandboxSetup.declined", "1");
    await expect(setUpSandboxFromSettings()).resolves.toEqual({ outcome: "ready" });
    expect(loadSandboxDeclined()).toBe(false);
  });
});
