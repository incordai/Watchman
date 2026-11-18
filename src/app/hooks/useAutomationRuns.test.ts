// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import type { Automation, AutomationRun, DueAutomationRun } from "../../features/automations/model/automations";
import { launchDeviceRuns } from "./useAutomationRuns";

const due = (id: string, prompt?: string): DueAutomationRun => ({
  automation: { id: "a-1", prompt: "Summarise yesterday's changes." } as Automation,
  run: { id, automationId: "a-1", trigger: "manual", status: "running", requestedBy: "device", prompt } as AutomationRun,
});

describe("a device's Run now is launched by the window", () => {
  it("launches each run the backend hands over, once, with its own prompt", async () => {
    const claim = vi.fn().mockResolvedValueOnce([due("r-1"), due("r-2", "Only the tests.")]).mockResolvedValue([]);
    const launch = vi.fn().mockResolvedValue(undefined);
    expect(await launchDeviceRuns(claim, launch)).toBe(2);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(launch.mock.calls.map(([item]) => item.run.id)).toEqual(["r-1", "r-2"]);
    // The next look (the tick, or the change event the claim raises) finds nothing and launches nothing.
    expect(await launchDeviceRuns(claim, launch)).toBe(0);
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it("launches nothing when there is nothing to take, and one failed launch does not stop the next", async () => {
    expect(await launchDeviceRuns(async () => [], vi.fn())).toBe(0);
    const launch = vi.fn().mockRejectedValueOnce(new Error("no agent")).mockResolvedValue(undefined);
    await launchDeviceRuns(async () => [due("r-1"), due("r-2")], launch);
    expect(launch).toHaveBeenCalledTimes(2);
  });
});
