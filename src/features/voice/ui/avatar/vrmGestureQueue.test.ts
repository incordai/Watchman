// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import type * as THREE from "three";
import { createGestureQueue } from "./vrmGestures";

/*
 * A reply's gestures keep up with what is being said (the owner, 2026-11-05: one
 * pose through a whole chat): one waiting at most, the newest, never the clip it
 * just played, and the automatic animations between them.
 */

const flush = () => new Promise<void>((done) => setTimeout(done, 0));

function stage() {
  const plays: string[] = [];
  let action: object | null = null;
  const applyPose = vi.fn();
  const queue = createGestureQueue({
    play: async (path) => {
      plays.push(path.split("/").pop()!.replace(".vrma", ""));
      action = { path };
      return true;
    },
    current: () => action as THREE.AnimationAction | null,
    stopRotation: () => undefined,
    applyPose,
    disposed: () => false,
  });
  queue.learn(["/c/shake_no.vrma", "/c/clap.vrma", "/c/bow.vrma", "/c/victory.vrma", "/c/thinking.vrma"]);
  /** The clip playing runs to its end. */
  const finish = async () => {
    queue.finished(action as THREE.AnimationAction);
    await flush();
  };
  return { queue, plays, applyPose, finish };
}

describe("a reply's gestures", () => {
  it("play at once when the character is free", async () => {
    const s = stage();
    s.queue.say("Market crash.", "shake_no");
    await flush();
    expect(s.plays).toEqual(["shake_no"]);
  });

  it("keep up: while one plays, only the newest sentence's waits, so old words get no gesture", async () => {
    const s = stage();
    s.queue.say("one", "shake_no");
    await flush();
    s.queue.say("two", "clap");
    s.queue.say("three", "bow");
    await s.finish();
    expect(s.plays).toEqual(["shake_no", "bow"]);
    await s.finish();
    expect(s.plays, "the dropped one never plays").toEqual(["shake_no", "bow"]);
  });

  it("go back to the automatic animations between moments, once the last has played", async () => {
    const s = stage();
    s.queue.say("one", "shake_no");
    await flush();
    expect(s.applyPose).not.toHaveBeenCalled();
    await s.finish();
    expect(s.applyPose).toHaveBeenCalledTimes(1);
  });

  it("never play the same clip twice in a row", async () => {
    const s = stage();
    s.queue.say("one", "bow");
    await flush();
    await s.finish();
    s.queue.say("two", "bow");
    await flush();
    expect(s.plays).toEqual(["bow"]);
    s.queue.say("three", "victory");
    await flush();
    s.queue.say("four", "bow");
    await s.finish();
    expect(s.plays).toEqual(["bow", "victory", "bow"]);
  });

  it("fall back to the moment the words call for when the character has not the clip", async () => {
    const s = stage();
    s.queue.say("Hello Ravi, what are we building today?", "dancing");
    await flush();
    // No "dancing" here, so the greeting's own words choose: no greeting clip is loaded either, so nothing plays.
    expect(s.plays).toEqual([]);
    s.queue.say("I fixed the login bug and the tests pass.", "dancing");
    await flush();
    // The success moment's clips this character has (victory, clap), taken in turn.
    expect(s.plays).toHaveLength(1);
    expect(["victory", "clap"]).toContain(s.plays[0]);
  });
});
