// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";

vi.mock("./speech", () => ({ speak: vi.fn(), speechInterrupts: () => 0 }));
vi.mock("./voicePreferences", () => ({ loadVoicePreferences: () => ({}) }));
vi.mock("./notificationSpeech", () => ({ isVoiceModeOpen: () => true }));

const { createSpeechQueue, SPEECH_RANK } = await import("./speechQueue");

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function harness() {
  const state = { blocked: false, interrupts: 0, active: 0, most: 0 };
  const said: string[] = [];
  const ends: Array<() => void> = [];
  const queue = createSpeechQueue({
    say: (words) =>
      new Promise<void>((resolve) => {
        said.push(words);
        state.active += 1;
        state.most = Math.max(state.most, state.active);
        ends.push(() => {
          state.active -= 1;
          resolve();
        });
      }),
    blocked: () => state.blocked,
    interrupts: () => state.interrupts,
  });
  const endOne = async () => {
    ends.shift()?.();
    await settle();
  };
  return { queue, said, state, endOne };
}

describe("voice mode's one line", () => {
  it("never has two things going at once", async () => {
    const { queue, said, state, endOne } = harness();
    void queue.say(SPEECH_RANK.main, "main one");
    void queue.say(SPEECH_RANK.btw, "side one");
    void queue.say(SPEECH_RANK.progress, "still working");
    await settle();
    expect(state.active).toBe(1);
    for (let i = 0; i < 4; i += 1) await endOne();
    expect(state.most).toBe(1);
    expect(said).toHaveLength(3);
  });

  it("lets what plays finish, then the side thread before the main agent, then a working line", async () => {
    const { queue, said, endOne } = harness();
    void queue.say(SPEECH_RANK.main, "main one");
    await settle();
    void queue.say(SPEECH_RANK.progress, "still working");
    void queue.say(SPEECH_RANK.main, "main two");
    void queue.say(SPEECH_RANK.btw, "side answer");
    await endOne();
    await endOne();
    await endOne();
    await endOne();
    expect(said).toEqual(["main one", "side answer", "main two", "still working"]);
  });

  it("puts an approval first of all", async () => {
    const { queue, said, endOne } = harness();
    void queue.say(SPEECH_RANK.main, "main one");
    await settle();
    void queue.say(SPEECH_RANK.btw, "side answer");
    void queue.say(SPEECH_RANK.approval, "the agent asks");
    await endOne();
    expect(said).toEqual(["main one", "the agent asks"]);
  });

  it("says sentences waiting in the same rank together, so the engine readies each ahead", async () => {
    const { queue, said, endOne } = harness();
    void queue.say(SPEECH_RANK.main, "One.");
    await settle();
    void queue.say(SPEECH_RANK.main, "Two.");
    void queue.say(SPEECH_RANK.main, "Three.");
    await endOne();
    expect(said).toEqual(["One.", "Two. Three."]);
  });

  it("starts nothing while the owner is talking, and goes on when they stop", async () => {
    const { queue, said, state } = harness();
    state.blocked = true;
    void queue.say(SPEECH_RANK.main, "One.");
    await settle();
    expect(said).toEqual([]);
    state.blocked = false;
    queue.pump();
    await settle();
    expect(said).toEqual(["One."]);
  });

  it("drops what waits when the owner stops speech, and takes what comes after", async () => {
    const { queue, said, state, endOne } = harness();
    void queue.say(SPEECH_RANK.main, "One.");
    await settle();
    let dropped = false;
    void queue.say(SPEECH_RANK.main, "Two.").then(() => (dropped = true));
    state.interrupts += 1;
    await endOne();
    expect(dropped).toBe(true);
    expect(said).toEqual(["One."]);
    void queue.say(SPEECH_RANK.main, "Three.");
    await settle();
    expect(said).toEqual(["One.", "Three."]);
  });
});
