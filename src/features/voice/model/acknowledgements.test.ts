// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const prepareSpeech = vi.fn();
vi.mock("./speech", () => ({ prepareSpeech: (...args: unknown[]) => prepareSpeech(...args) }));
const prefs = { voiceSource: "engine", engineVoice: "af_heart" };
vi.mock("./voicePreferences", () => ({
  loadVoicePreferences: () => prefs,
  subscribeVoicePreferences: () => () => undefined,
}));
const profile = { state: { status: "none" } as unknown };
const profileListeners: (() => void)[] = [];
vi.mock("../../profile/model/userProfile", () => ({
  profileSnapshot: () => profile.state,
  subscribeProfile: (listener: () => void) => {
    profileListeners.push(listener);
    return () => undefined;
  },
}));

const {
  acknowledgementLines,
  chatAcknowledgement,
  firstName,
  nextAcknowledgement,
  pickPreparedAcknowledgement,
  preparedAcknowledgement,
  resetAcknowledgementsForTests,
  sessionAcknowledgement,
  warmAcknowledgements,
} = await import("./acknowledgements");

const saved = (name: string) => ({ status: "saved", profile: { name }, line: "" }) as never;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  resetAcknowledgementsForTests();
  prepareSpeech.mockReset();
  prefs.voiceSource = "engine";
  profile.state = { status: "none" };
});

describe("what hands-free says as a message is sent", () => {
  it("uses the first name from the profile, and reads well without one", () => {
    expect(firstName(saved("  Ravi Kumar "))).toBe("Ravi");
    expect(firstName({ status: "none" })).toBe("");
    expect(nextAcknowledgement("answer", "Ravi")).toBe("Okay Ravi, let me find that for you.");
    expect(nextAcknowledgement("answer", "")).toBe("Sure, give me a moment.");
    expect(nextAcknowledgement("agent", "Ravi")).toBe("Let me hand this to my agent, Ravi. I'll get back to you with more.");
    expect(nextAcknowledgement("research", "Ravi")).toBe("Let me do some research for you, Ravi. Give it a little time.");
  });

  it("takes turns, so the same words don't come every time", () => {
    const said = [1, 2, 3, 4].map(() => nextAcknowledgement("answer", ""));
    expect(new Set(said.slice(0, 3)).size).toBe(3);
    expect(said[3]).toBe(said[0]);
  });

  it("uses conversational processing acknowledgements on follow-up replies to assistant questions", () => {
    const history = [
      { role: "user", text: "Help me grow my startup" },
      { role: "assistant", text: "Here is a plan. Quick question — what is your main focus this month?" },
    ];
    expect(chatAcknowledgement({ withResearch: false, history, userText: "Getting our first 100 paying users" })).toBe("followup");
    expect(nextAcknowledgement("followup", "Ravi")).toBe("Got it Ravi, let me process that.");
    expect(nextAcknowledgement("followup", "")).toBe("Thanks, let me take that in.");
    // Fresh lookup questions still use "answer", and research mode uses "research".
    expect(chatAcknowledgement({ withResearch: false, history: [], userText: "What is Bitcoin's price?" })).toBe("answer");
    expect(chatAcknowledgement({ withResearch: true, history, userText: "Let's check" })).toBe("research");
  });

  it("fits what a coding session was asked", () => {
    expect(sessionAcknowledgement(undefined)).toBe("agent");
    expect(sessionAcknowledgement({ research: true })).toBe("research");
    expect(sessionAcknowledgement({ intent: "plan" })).toBe("plan");
    expect(sessionAcknowledgement({ intent: "orchestrate", research: true })).toBe("plan");
  });
});

describe("the lines made ahead", () => {
  it("are made once each in the engine's voice, with the name, and played only when ready", async () => {
    profile.state = saved("Ravi");
    const audio = {} as AudioBuffer;
    const finishers: ((buffer: AudioBuffer) => void)[] = [];
    prepareSpeech.mockImplementation(() => new Promise<AudioBuffer>((resolve) => finishers.push(resolve)));
    warmAcknowledgements();
    const lines = acknowledgementLines("Ravi");
    // Every kind's first line is made before any second one.
    expect(lines.slice(0, 4)).toEqual([
      "Okay Ravi, let me find that for you.",
      "Let me do some research for you, Ravi. Give it a little time.",
      "Let me hand this to my agent, Ravi. I'll get back to you with more.",
      "Let me plan that out for you, Ravi.",
    ]);
    expect(prepareSpeech).toHaveBeenCalledTimes(2);
    // SPEC CHANGED, 2026-11-23 / 2026-12-15: only the two immediate conversational
    // lines (answer + followup) warm AHEAD so opening hands-free never floods STT/TTS.
    expect(prepareSpeech).toHaveBeenCalledWith(lines[0], "af_heart", "ahead");
    expect(prepareSpeech).toHaveBeenCalledWith("Got it Ravi, let me process that.", "af_heart", "ahead");
    // Still being made: not waited for.
    expect(preparedAcknowledgement(lines[0]!)).toBeNull();
    finishers[0]!(audio);
    await settle();
    expect(preparedAcknowledgement(lines[0]!)).toBe(audio);
    // Warming again makes nothing new.
    warmAcknowledgements();
    expect(prepareSpeech).toHaveBeenCalledTimes(2);
  });

  it("follow the name saved in the profile: a new name is made again, never a fixed one", () => {
    prepareSpeech.mockImplementation(() => new Promise<AudioBuffer>(() => undefined));
    profile.state = saved("Ravi");
    warmAcknowledgements();
    expect(prepareSpeech).toHaveBeenCalledWith("Okay Ravi, let me find that for you.", "af_heart", "ahead");
    // The profile is saved with another name: the lines are made again with it.
    profile.state = saved("Asha Rao");
    for (const listener of profileListeners) listener();
    expect(prepareSpeech).toHaveBeenCalledWith("Okay Asha, let me find that for you.", "af_heart", "ahead");
    expect(nextAcknowledgement("answer", firstName(profile.state as never))).toBe("Okay Asha, let me find that for you.");
  });

  it("are tried again after the engine couldn't make them, and not made for the system's voice", async () => {
    prepareSpeech.mockRejectedValue(new Error("no engine"));
    warmAcknowledgements();
    await settle();
    const first = prepareSpeech.mock.calls.length;
    warmAcknowledgements();
    expect(prepareSpeech.mock.calls.length).toBe(first * 2);
    prepareSpeech.mockClear();
    prefs.voiceSource = "system";
    warmAcknowledgements();
    expect(prepareSpeech).not.toHaveBeenCalled();
    expect(preparedAcknowledgement("anything")).toBeNull();
  });

  it("reuses an already-warm Kokoro buffer on rotated follow-ups and lazily warms the next variant", async () => {
    profile.state = saved("Ravi");
    const audioFollowup0 = { id: "f0" } as unknown as AudioBuffer;
    const audioAnswer0 = { id: "a0" } as unknown as AudioBuffer;
    const finishers: Array<{ text: string; resolve: (buf: AudioBuffer) => void }> = [];
    prepareSpeech.mockImplementation(
      (text: string) => new Promise<AudioBuffer>((resolve) => finishers.push({ text, resolve })),
    );
    warmAcknowledgements();
    finishers[0]!.resolve(audioAnswer0);
    finishers[1]!.resolve(audioFollowup0);
    await settle();

    // Turn 1 followup uses followup[0] directly and lazily warms followup[1].
    const turn1 = pickPreparedAcknowledgement("followup", "Ravi");
    expect(turn1.audio).toBe(audioFollowup0);
    expect(prepareSpeech).toHaveBeenCalledWith("Thanks Ravi, let me take that in.", "af_heart", "ahead");

    // Turn 2 followup rotates to followup[1], which is still warming — reuses warm Kokoro buffer!
    const turn2 = pickPreparedAcknowledgement("followup", "Ravi");
    expect(turn2.audio).toBe(audioFollowup0);

    // Research turn when research[0] isn't warm yet also reuses a warm Kokoro buffer instead of falling back!
    const researchTurn = pickPreparedAcknowledgement("research", "Ravi");
    expect(researchTurn.audio).toBe(audioFollowup0);
    expect(prepareSpeech).toHaveBeenCalledWith(
      "Let me do some research for you, Ravi. Give it a little time.",
      "af_heart",
      "ahead",
    );
  });
});
