// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The character's closing line when real work ends (the owner, 2026-11-04), with
 * what says it faked: when it is said, and that the character leaves only after
 * hearing it through.
 */

const speech = vi.hoisted(() => ({
  said: [] as string[],
  interrupts: 0,
  cutOff: false,
  /** The line takes until this settles: said mid-way, as a real one is. */
  until: null as Promise<void> | null,
}));

vi.mock("./speechQueue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./speechQueue")>()),
  speechQueue: {
    say: async (_rank: number, words: string) => {
      speech.said.push(words);
      if (speech.until) await speech.until;
      if (speech.cutOff) speech.interrupts += 1;
    },
    pump: () => undefined,
    busy: () => false,
    run: async () => undefined,
  },
}));
vi.mock("./speech", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./speech")>()),
  speechInterrupts: () => speech.interrupts,
}));

const { setVoiceModeOpen } = await import("./notificationSpeech");
const {
  beginTurnSpeech,
  cancelTurnSpeech,
  sayWorkDone,
  setChatMode,
  setWakeCanBeHeard,
  subscribeWorkDone,
  workDoneDue,
  WORK_DONE_LINE,
  WORK_DONE_MIN_MS,
} = await import("./turnSpeech");

const LONG = WORK_DONE_MIN_MS + 1_000;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const reply = "All of it is in place.";

describe("when the closing line is due", () => {
  const due = { ok: true, turnMs: LONG, chat: false, reply, waitsOnOwner: false };

  it("is due after real work that ended well", () => {
    expect(workDoneDue(due)).toBe(true);
  });

  it("isn't due after a quick answer", () => {
    expect(workDoneDue({ ...due, turnMs: WORK_DONE_MIN_MS - 1 })).toBe(false);
  });

  it("isn't due after a failed turn", () => {
    expect(workDoneDue({ ...due, ok: false })).toBe(false);
  });

  it("isn't due when the agent ended on a question: the work isn't done, it waits on the owner", () => {
    expect(workDoneDue({ ...due, reply: "Should I also update the tests?  " })).toBe(false);
  });

  it("isn't due in chat mode, where the side conversation goes on", () => {
    expect(workDoneDue({ ...due, chat: true })).toBe(false);
  });

  // The Mac, 2026-11-17: a Codex turn stopped on "your approval of the folder layout"
  // with a card open, and was called done.
  it("isn't due when the turn left a question or approval card open, whatever the reply ends with", () => {
    expect(workDoneDue({ ...due, waitsOnOwner: true })).toBe(false);
    expect(workDoneDue({ ...due, waitsOnOwner: false })).toBe(true);
  });
});

describe("saying it", () => {
  const left = vi.fn();
  let unsubscribe = () => undefined as void;

  beforeEach(() => {
    unsubscribe();
    speech.said.length = 0;
    speech.interrupts = 0;
    speech.cutOff = false;
    speech.until = null;
    setWakeCanBeHeard(true);
    left.mockClear();
    setChatMode(false);
    setVoiceModeOpen(true, "s1");
    unsubscribe = subscribeWorkDone(left);
  });

  it("says the line after long work, and only then tells the character to go", async () => {
    beginTurnSpeech("s1");
    sayWorkDone("s1", true, reply, Date.now() + LONG);
    expect(left).not.toHaveBeenCalled();
    await settle();
    expect(speech.said).toEqual([WORK_DONE_LINE]);
    expect(left).toHaveBeenCalledTimes(1);
  });

  it("keeps the character when the owner cut the line off", async () => {
    speech.cutOff = true;
    beginTurnSpeech("s1");
    sayWorkDone("s1", true, reply, Date.now() + LONG);
    await settle();
    expect(left).not.toHaveBeenCalled();
  });

  it("stays silent for a session that isn't voice mode's", async () => {
    beginTurnSpeech("other");
    sayWorkDone("other", true, reply, Date.now() + LONG);
    await settle();
    expect(speech.said).toEqual([]);
  });

  it("stays silent when the owner stopped the turn", async () => {
    beginTurnSpeech("s1");
    cancelTurnSpeech("s1");
    sayWorkDone("s1", true, reply, Date.now() + LONG);
    await settle();
    expect(speech.said).toEqual([]);
  });

  it("says it once for a turn", async () => {
    beginTurnSpeech("s1");
    sayWorkDone("s1", true, reply, Date.now() + LONG);
    sayWorkDone("s1", true, reply, Date.now() + LONG);
    await settle();
    expect(speech.said).toHaveLength(1);
  });

  // Finding 11: the owner said "bye", and the microphone is closing or closed.
  it("isn't said when \"wake up\" couldn't be heard, and doesn't send the character anywhere", async () => {
    setWakeCanBeHeard(false);
    beginTurnSpeech("s1");
    sayWorkDone("s1", true, reply, Date.now() + LONG);
    await settle();
    expect(speech.said).toEqual([]);
    expect(left).not.toHaveBeenCalled();
  });

  it("isn't said, and doesn't send the character away, while a card waits on the owner", async () => {
    const turn = beginTurnSpeech("s1");
    sayWorkDone("s1", true, reply, Date.now() + LONG, turn, true);
    await settle();
    expect(speech.said).toEqual([]);
    expect(left).not.toHaveBeenCalled();
  });

  // Finding 13: a queued follow-up doesn't go through the composer's stop.
  it("gives way to a new turn: the character stays for it", async () => {
    let finishLine = () => undefined as void;
    speech.until = new Promise((resolve) => (finishLine = resolve));
    beginTurnSpeech("s1");
    sayWorkDone("s1", true, reply, Date.now() + LONG);
    await settle();
    expect(speech.said).toEqual([WORK_DONE_LINE]);
    beginTurnSpeech("s1");
    finishLine();
    await settle();
    expect(left).not.toHaveBeenCalled();
  });

  it("doesn't give way to another session's turn", async () => {
    let finishLine = () => undefined as void;
    speech.until = new Promise((resolve) => (finishLine = resolve));
    beginTurnSpeech("s1");
    sayWorkDone("s1", true, reply, Date.now() + LONG);
    await settle();
    beginTurnSpeech("other");
    finishLine();
    await settle();
    expect(left).toHaveBeenCalledTimes(1);
  });

  // Finding 13: a reply being summarized can take until the next turn has begun.
  it("of an older turn is dropped, and leaves the new turn its own", async () => {
    const older = beginTurnSpeech("s1");
    const newer = beginTurnSpeech("s1");
    sayWorkDone("s1", true, reply, Date.now() + LONG, older);
    await settle();
    expect(speech.said).toEqual([]);
    sayWorkDone("s1", true, reply, Date.now() + LONG, newer);
    await settle();
    expect(speech.said).toEqual([WORK_DONE_LINE]);
  });

  it("mentions the wake command the owner comes back with", () => {
    expect(WORK_DONE_LINE).toContain("wake up");
    expect(WORK_DONE_LINE).toContain("good luck and take care");
  });
});
