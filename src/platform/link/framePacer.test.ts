// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FRAMES_PER_SEC, FramePacer } from "./framePacer";

describe("the phone's frames stay under the relay's limit", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("a burst goes out in order, never more than the limit in any second, none lost", () => {
    const sent: { text: string; at: number }[] = [];
    const pacer = new FramePacer((text) => sent.push({ text, at: Date.now() }));
    const burst = Array.from({ length: 100 }, (_, i) => `f${i}`);
    for (const frame of burst) pacer.push(frame);

    expect(sent).toHaveLength(FRAMES_PER_SEC);
    vi.advanceTimersByTime(3000);
    expect(sent.map((s) => s.text)).toEqual(burst);
    for (const { at } of sent) {
      expect(sent.filter((s) => s.at >= at && s.at < at + 1000).length).toBeLessThanOrEqual(FRAMES_PER_SEC);
    }
  });

  it("frames waiting when the socket goes are dropped, not sent on the next", () => {
    const sent: string[] = [];
    const pacer = new FramePacer((text) => sent.push(text));
    for (let i = 0; i < FRAMES_PER_SEC + 5; i += 1) pacer.push(`f${i}`);
    expect(pacer.waiting).toBe(5);
    pacer.clear();
    vi.advanceTimersByTime(2000);
    expect(sent).toHaveLength(FRAMES_PER_SEC);
  });
});
