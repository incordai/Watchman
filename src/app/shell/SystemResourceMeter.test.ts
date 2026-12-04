// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  clampPercent,
  formatResourceTooltip,
  resourceBarCount,
  resourceTone,
} from "./SystemResourceMeter";

describe("SystemResourceMeter helpers", () => {
  it("maps utilization percentages into 0..5 signal bars", () => {
    expect(resourceBarCount(0)).toBe(0);
    expect(resourceBarCount(1)).toBe(1);
    expect(resourceBarCount(20)).toBe(1);
    expect(resourceBarCount(21)).toBe(2);
    expect(resourceBarCount(50)).toBe(3);
    expect(resourceBarCount(61)).toBe(4);
    expect(resourceBarCount(80)).toBe(4);
    expect(resourceBarCount(81)).toBe(5);
    expect(resourceBarCount(100)).toBe(5);
    expect(resourceBarCount(140)).toBe(5);
    expect(resourceBarCount(-5)).toBe(0);
  });

  it("colors bars green <=50%, yellow 51-80%, red >80%", () => {
    expect(resourceTone(0)).toBe("green");
    expect(resourceTone(50)).toBe("green");
    expect(resourceTone(51)).toBe("yellow");
    expect(resourceTone(80)).toBe("yellow");
    expect(resourceTone(81)).toBe("red");
    expect(resourceTone(100)).toBe("red");
  });

  it("clamps non-finite and out-of-range percentages safely", () => {
    expect(clampPercent(Number.NaN)).toBe(0);
    expect(clampPercent(-12)).toBe(0);
    expect(clampPercent(125)).toBe(100);
    expect(clampPercent(49.6)).toBe(50);
  });

  it("formats tooltip with available CPU, GPU, and RAM headroom", () => {
    const text = formatResourceTooltip({
      cpuPercent: 35,
      gpuPercent: 18,
      memoryPercent: 62,
      freeMemoryBytes: 3 * 1024 ** 3,
      totalMemoryBytes: 8 * 1024 ** 3,
      cpuCores: 8,
    });
    expect(text).toContain("CPU 35% used (65% free · 8 cores)");
    expect(text).toContain("GPU 18% used (82% free)");
    expect(text).toContain("RAM 62% used (3.0 GB free of 8.0 GB)");
  });

  it("omits GPU cleanly when unavailable", () => {
    const text = formatResourceTooltip({
      cpuPercent: 20,
      gpuPercent: null,
      memoryPercent: 40,
      freeMemoryBytes: null,
      totalMemoryBytes: null,
      cpuCores: 1,
    });
    expect(text).toContain("1 core)");
    expect(text).not.toContain("GPU");
    expect(text).toContain("RAM 40% used (60% free)");
  });
});
