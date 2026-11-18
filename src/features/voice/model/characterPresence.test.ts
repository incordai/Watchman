// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// The character stays on its place across a page change, and walks in only when voice mode starts
// or it comes back from being sent away (characterPresence.ts; the owner, 2026-11-11).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOSED_FOR_GOOD_MS, characterPresent, markCharacterArrived, markCharacterLeft } from "./characterPresence";
import { setVoiceModeOpen } from "./notificationSpeech";

beforeEach(() => {
  vi.useFakeTimers();
  setVoiceModeOpen(true);
  markCharacterLeft();
});
afterEach(() => {
  setVoiceModeOpen(false);
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

describe("the character's place", () => {
  it("is empty when voice mode starts, and taken once it has walked in", () => {
    expect(characterPresent()).toBe(false);
    markCharacterArrived();
    expect(characterPresent()).toBe(true);
  });

  it("is kept across a page change, which closes and reopens voice mode at once", () => {
    markCharacterArrived();
    setVoiceModeOpen(false);
    setVoiceModeOpen(true);
    vi.advanceTimersByTime(CLOSED_FOR_GOOD_MS * 2);
    expect(characterPresent(), "a rebuilt stage stands it in place, no walk-in").toBe(true);
  });

  it("is given up when voice mode stays closed, so the next start walks in", () => {
    markCharacterArrived();
    setVoiceModeOpen(false);
    vi.advanceTimersByTime(CLOSED_FOR_GOOD_MS - 1);
    expect(characterPresent(), "not yet: it may be a page change").toBe(true);
    vi.advanceTimersByTime(2);
    expect(characterPresent()).toBe(false);
  });

  it("is given up when the character walks off (sleep, go away), so waking walks it back in", () => {
    markCharacterArrived();
    markCharacterLeft();
    expect(characterPresent()).toBe(false);
  });
});
