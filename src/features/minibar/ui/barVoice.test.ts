// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({ emit: () => Promise.resolve(), listen: () => Promise.resolve(() => undefined) }));

const { waveHeights } = await import("./BarVoice");

describe("the voice wave beside the bar's blob", () => {
  it("lies flat while nobody talks, and in a quiet room", () => {
    for (const level of [0, 0.02]) {
      expect(new Set(waveHeights(level, 1.3))).toEqual(new Set([4]));
    }
  });

  it("rises with the voice, tallest next to the blob", () => {
    const loud = waveHeights(1, 0, true);
    const soft = waveHeights(0.3, 0, true);
    expect(loud[0]).toBe(34);
    expect(loud).toEqual([...loud].sort((a, b) => b - a));
    soft.forEach((h, i) => expect(h).toBeLessThan(loud[i]!));
    expect(Math.min(...soft)).toBeGreaterThanOrEqual(4);
  });

  it("moves like speech: the bars tremble at their own pace", () => {
    const a = waveHeights(0.8, 0.10);
    const b = waveHeights(0.8, 0.37);
    expect(a).not.toEqual(b);
    a.concat(b).forEach((h) => expect(h).toBeGreaterThanOrEqual(4) && expect(h).toBeLessThanOrEqual(34));
  });
});
