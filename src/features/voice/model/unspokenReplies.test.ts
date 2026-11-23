// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * NEVER DROP A REPLY SILENTLY (the owner's Mac, 2026-11-23: a reply allowed by voice mode at 18:48:02, the engine timing out
 * at 18:55:22, and nothing heard or shown). A reply that could not be said is told in the chat, once, until a reply is heard
 * again.
 */

const reported = vi.fn();
const cleared = vi.fn();
vi.mock("../../notifications/model/errorNotices", () => ({
  reportError: (...args: unknown[]) => reported(...args),
  clearError: (key: string) => cleared(key),
}));

import { tellSpeechOutcome, type SpeechOutcome, type SpeechResult } from "./speechOutcome";
import { resetUnspokenForTests, setUnspokenReporter, type UnspokenNote } from "./unspokenReplies";
import { setVoiceModeOpen } from "./notificationSpeech";

let item = 0;
const outcome = (result: SpeechResult, what = "reply", detail = ""): SpeechOutcome => ({
  item: ++item,
  what,
  source: "engine",
  result,
  chars: 20,
  detail,
});

afterEach(() => {
  resetUnspokenForTests();
  setVoiceModeOpen(false);
  reported.mockClear();
  cleared.mockClear();
});

describe("a reply that could not be said", () => {
  // Fails if a reply the owner could not hear leaves no trace in the chat.
  it("is told in voice mode's chat once, with why, until a reply is heard again", () => {
    const notes: UnspokenNote[] = [];
    setUnspokenReporter((note) => notes.push(note));
    setVoiceModeOpen(true, "lead");
    tellSpeechOutcome(outcome("engine_failed", "reply", "engine: the memory engine didn't answer within 30 s"));
    tellSpeechOutcome(outcome("engine_failed"));
    expect(notes).toHaveLength(1);
    expect(notes[0]!.sessionId).toBe("lead");
    // In plain words, nothing technical (the owner, 2026-11-23); the technical why stays in the log.
    expect(notes[0]!.text).toBe("The reply could not be spoken: the voice took too long.");
    expect(notes[0]!.detail).toMatch(/30 s/);
    // A later reply that speaks fine does not repeat the old note.
    tellSpeechOutcome(outcome("played"));
    tellSpeechOutcome(outcome("played"));
    expect(notes).toHaveLength(1);
    // A new failure after it is told again.
    tellSpeechOutcome(outcome("suspended"));
    expect(notes.map((note) => note.text)).toEqual([
      "The reply could not be spoken: the voice took too long.",
      "The reply could not be spoken: the sound could not start on this computer.",
    ]);
  });

  it("is not told when the owner stopped it, or for anything but a reply", () => {
    const notes: UnspokenNote[] = [];
    setUnspokenReporter((note) => notes.push(note));
    tellSpeechOutcome(outcome("stopped"));
    tellSpeechOutcome(outcome("engine_failed", "notification"));
    tellSpeechOutcome(outcome("blocked", "acknowledgement"));
    expect(notes).toEqual([]);
  });

  it("shows as one notice card in plain words when no chat takes it, and the card goes once a reply is heard", () => {
    setUnspokenReporter(null);
    tellSpeechOutcome(outcome("blocked", "reply", "system voice: not-allowed"));
    tellSpeechOutcome(outcome("blocked", "reply", "system voice: not-allowed"));
    expect(reported).toHaveBeenCalledTimes(1);
    expect(reported.mock.calls[0]).toEqual([
      "voice:unspoken",
      "A reply wasn't spoken",
      { say: "The reply could not be spoken: this computer did not allow speaking." },
    ]);
    tellSpeechOutcome(outcome("played"));
    expect(cleared).toHaveBeenCalledWith("voice:unspoken");
  });
});
