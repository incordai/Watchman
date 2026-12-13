// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0
// @vitest-environment happy-dom

// The talking gestures (vrmGestures.ts `startTalkGestures`): the owner, 2026-11-19, "add the talking
// animation for when the character speaks", from his pack's talk clips.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TALK_GESTURES } from "../../model/gestures";
import { TALK_CHECK_MS, TALK_GAP_MS, nextTalkGesture, startTalkGestures } from "./vrmGestures";

describe("the talking gestures", () => {
  let now = 0;
  beforeEach(() => {
    vi.useFakeTimers();
    now = 0;
  });
  afterEach(() => vi.useRealTimers());

  /** Runs the watch for `ms`, the clock moving with it. */
  const run = (ms: number) => {
    for (let t = 0; t < ms; t += TALK_CHECK_MS) {
      now += TALK_CHECK_MS;
      vi.advanceTimersByTime(TALK_CHECK_MS);
    }
  };

  it("never picks the same gesture twice running, and reaches every one", () => {
    let previous = "";
    const seen = new Set<string>();
    for (let i = 0; i < 400; i += 1) {
      const next = nextTalkGesture(previous, Math.random);
      expect(next).not.toBe(previous);
      expect(TALK_GESTURES).toContain(next);
      seen.add(next);
      previous = next;
    }
    expect(seen.size).toBe(TALK_GESTURES.length);
  });

  it("gestures while she speaks, one after each pause, and not before the first pause is over", () => {
    const played: string[] = [];
    const talk = startTalkGestures({ canTalk: () => true, gesture: (name) => played.push(name) > 0, random: () => 0, now: () => now });
    run(TALK_GAP_MS[0]);
    expect(played).toEqual([]);
    run(TALK_CHECK_MS * 2);
    expect(played).toHaveLength(1);
    // One more pause (the shortest, `random` 0) brings exactly one more.
    run(TALK_GAP_MS[0]);
    expect(played).toHaveLength(2);
    expect(played[1]).not.toBe(played[0]);
    talk.stop();
  });

  it("does nothing while she is not speaking or another gesture plays, and waits a whole pause after", () => {
    const played: string[] = [];
    let can = false;
    const talk = startTalkGestures({ canTalk: () => can, gesture: (name) => played.push(name) > 0, random: () => 0, now: () => now });
    run(TALK_GAP_MS[1] * 3);
    expect(played).toEqual([]);
    can = true;
    run(TALK_GAP_MS[0] - TALK_CHECK_MS);
    expect(played).toEqual([]);
    run(TALK_CHECK_MS * 3);
    expect(played).toHaveLength(1);
    talk.stop();
    run(TALK_GAP_MS[1] * 3);
    expect(played).toHaveLength(1);
  });

  it("in code mode plays ONLY professional talk_* gestures and never casual talking_* poses", () => {
    const played: string[] = [];
    const talk = startTalkGestures({
      canTalk: () => true,
      codeMode: () => true,
      gesture: (name) => played.push(name) > 0,
      random: () => 0,
      now: () => now,
    });
    for (let i = 0; i < 15; i += 1) {
      run(TALK_GAP_MS[0] + TALK_CHECK_MS * 2);
    }
    talk.stop();
    expect(played.length).toBeGreaterThanOrEqual(10);
    for (const clip of played) {
      expect(clip.startsWith("talk_"), `code mode must only play talk_*, got "${clip}"`).toBe(true);
      expect(clip.startsWith("talking_"), `code mode must never play talking_*, got "${clip}"`).toBe(false);
    }
  });
});
