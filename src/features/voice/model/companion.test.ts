// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  COMPANION_TICK_MS,
  IDLE_LEAVE_AFTER_MS,
  IDLE_LINE_AFTER_MS,
  WORKING_BRIEF_MS,
  WORKING_LONG_MS,
  WORKING_QUIET_AFTER_SPEECH_MS,
  WORKING_REPEAT_MS,
  WORKING_VERY_LONG_MS,
  allIdleLines,
  allWorkingLines,
  createCompanion,
  type CompanionInputs,
} from "./companion";

const base: CompanionInputs = {
  now: 0,
  busy: false,
  busyFor: 0,
  phase: null,
  waitingOnOwner: false,
  answeringAside: false,
  speaking: false,
  ownerTalking: false,
  speechPending: false,
  asleep: false,
  name: "Asha",
};

/** Runs the clock in ticks from `from` to `to`, with `input` holding. */
function run(companion: ReturnType<typeof createCompanion>, from: number, to: number, input: Partial<CompanionInputs> = {}) {
  for (let now = from; now <= to; now += COMPANION_TICK_MS) {
    companion.tick({ ...base, ...input, now, busyFor: input.busy ? now - from : 0 });
  }
}

describe("the working lines", () => {
  let said: string[];
  let companion: ReturnType<typeof createCompanion>;
  beforeEach(() => {
    said = [];
    companion = createCompanion({ say: (line) => said.push(line), leave: vi.fn(), random: () => 0 });
  });

  it("come at each threshold, at a relaxed pace", () => {
    run(companion, 0, WORKING_BRIEF_MS - COMPANION_TICK_MS, { busy: true });
    expect(said).toHaveLength(0);
    run(companion, 0, WORKING_BRIEF_MS, { busy: true });
    expect(said).toHaveLength(1);
    said.length = 0;
    companion = createCompanion({ say: (line) => said.push(line), leave: vi.fn(), random: () => 0 });
    run(companion, 0, WORKING_VERY_LONG_MS + WORKING_REPEAT_MS, { busy: true });
    expect(said).toHaveLength(4);
    expect(WORKING_BRIEF_MS).toBeLessThan(WORKING_LONG_MS);
    expect(WORKING_LONG_MS).toBeLessThan(WORKING_VERY_LONG_MS);
  });

  it("never repeat the same line in a row", () => {
    run(companion, 0, 60 * 60_000, { busy: true });
    expect(said.length).toBeGreaterThan(5);
    for (let i = 1; i < said.length; i += 1) expect(said[i]).not.toBe(said[i - 1]);
  });

  it("say nothing during speech, while the owner talks, or when something waits to be said", () => {
    for (const hold of [{ speaking: true }, { ownerTalking: true }, { speechPending: true }, { answeringAside: true }, { waitingOnOwner: true }]) {
      said.length = 0;
      const quiet = createCompanion({ say: (line) => said.push(line), leave: vi.fn(), random: () => 0 });
      run(quiet, 0, WORKING_VERY_LONG_MS, { busy: true, ...hold });
      expect(said).toEqual([]);
    }
  });

  it("wait after speech: the owner just heard how it goes", () => {
    const speaking = 100_000;
    companion.tick({ ...base, busy: true, busyFor: speaking, speaking: true, now: speaking });
    companion.tick({ ...base, busy: true, busyFor: speaking + 1000, now: speaking + 1000 });
    expect(said).toEqual([]);
    const later = speaking + WORKING_QUIET_AFTER_SPEECH_MS;
    companion.tick({ ...base, busy: true, busyFor: later, now: later });
    expect(said).toHaveLength(1);
  });

  it("name a phase only when a tool really shows it", () => {
    run(companion, 0, WORKING_BRIEF_MS, { busy: true, phase: "testing" });
    expect(said[0]).toMatch(/test/i);
    said.length = 0;
    const plain = createCompanion({ say: (line) => said.push(line), leave: vi.fn(), random: () => 0 });
    run(plain, 0, WORKING_VERY_LONG_MS + WORKING_REPEAT_MS * 5, { busy: true });
    const claimsTests = said.filter((line) => /running tests|tests are running/i.test(line));
    expect(claimsTests).toEqual([]);
  });

  it("never claim something that may not have happened", () => {
    const claims = /\b(passed|passing|succeeded|fixed|completed|done|all good|works now|solved)\b/i;
    for (const line of allWorkingLines("Asha")) expect(line).not.toMatch(claims);
  });

  it("include the owner's own words, with their saved name and never another", () => {
    const lines = allWorkingLines("Asha");
    expect(lines.some((line) => line.startsWith("I know it's been long, Asha."))).toBe(true);
    expect(allWorkingLines("").some((line) => line.startsWith("I know it's been long."))).toBe(true);
    expect(allWorkingLines("").join(" ")).not.toContain("Ravi");
  });
});

describe("the idle line", () => {
  let said: string[];
  let leave: ReturnType<typeof vi.fn>;
  let companion: ReturnType<typeof createCompanion>;
  beforeEach(() => {
    said = [];
    leave = vi.fn();
    companion = createCompanion({ say: (line) => said.push(line), leave, random: () => 0 });
  });

  it("is said once after a long quiet, then the character leaves after a further while", () => {
    run(companion, 0, IDLE_LINE_AFTER_MS - COMPANION_TICK_MS);
    expect(said).toEqual([]);
    run(companion, IDLE_LINE_AFTER_MS - COMPANION_TICK_MS, IDLE_LINE_AFTER_MS + COMPANION_TICK_MS);
    expect(said).toHaveLength(1);
    expect(leave).not.toHaveBeenCalled();
    run(companion, IDLE_LINE_AFTER_MS + COMPANION_TICK_MS * 2, IDLE_LINE_AFTER_MS + IDLE_LEAVE_AFTER_MS + COMPANION_TICK_MS * 2);
    expect(said).toHaveLength(1);
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it("is never said while an agent runs", () => {
    run(companion, 0, IDLE_LINE_AFTER_MS * 3, { busy: true, name: "" });
    expect(said.some((line) => /boring|idle|walk away/i.test(line))).toBe(false);
    expect(leave).not.toHaveBeenCalled();
  });

  it("starts over when the owner talks", () => {
    run(companion, 0, IDLE_LINE_AFTER_MS - COMPANION_TICK_MS);
    run(companion, IDLE_LINE_AFTER_MS, IDLE_LINE_AFTER_MS, { ownerTalking: true });
    run(companion, IDLE_LINE_AFTER_MS + COMPANION_TICK_MS, IDLE_LINE_AFTER_MS * 2 - COMPANION_TICK_MS);
    expect(said).toEqual([]);
  });

  it("counts the leaving from when the line has been said", () => {
    run(companion, 0, IDLE_LINE_AFTER_MS);
    const saidAt = IDLE_LINE_AFTER_MS;
    run(companion, saidAt + COMPANION_TICK_MS, saidAt + 60_000, { speaking: true });
    run(companion, saidAt + 60_000 + COMPANION_TICK_MS, saidAt + 60_000 + IDLE_LEAVE_AFTER_MS - COMPANION_TICK_MS);
    expect(leave).not.toHaveBeenCalled();
    run(companion, saidAt + 60_000 + IDLE_LEAVE_AFTER_MS, saidAt + 60_000 + IDLE_LEAVE_AFTER_MS);
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it("is quiet once the character has already left", () => {
    run(companion, 0, IDLE_LINE_AFTER_MS * 3, { asleep: true });
    expect(said).toEqual([]);
  });

  it("uses the saved name, and no name at all when there is none", () => {
    for (const line of allIdleLines("Asha")) expect(line).toContain("Asha");
    for (const line of allIdleLines("")) {
      expect(line).not.toContain("Ravi");
      expect(line).not.toMatch(/, \./);
    }
    expect(new Set(allIdleLines("Asha")).size).toBeGreaterThan(1);
  });
});
