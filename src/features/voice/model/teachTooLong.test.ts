// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { Dictation, type OpenCapture } from "./dictation";
import { TOO_LONG_MESSAGE, activeTake, hear, startTeach, tooLong } from "./voiceTeach";

const RATE = 16_000;
const len = (ms: number) => Math.round((RATE * ms) / 1000);
const voice = (ms: number) =>
  Float32Array.from({ length: len(ms) }, (_, i) => {
    const t = (2 * Math.PI * 150 * i) / RATE;
    return 0.2 * (Math.sin(t) + 0.5 * Math.sin(2 * t) + 0.3 * Math.sin(3 * t));
  });
const quiet = (ms: number) => new Float32Array(len(ms));
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function listening(onTooLong: (speechMs: number) => void) {
  const transcribe = vi.fn(async () => "sleep");
  const open: OpenCapture = () => Promise.resolve({ stop: vi.fn() });
  const dictation = new Dictation(
    { onText: vi.fn(), onState: vi.fn(), onError: vi.fn(), onHeard: vi.fn(), onTooLong },
    () => "en",
    open,
    transcribe,
  );
  dictation.start();
  dictation.setCommandsOnly(true);
  const say = async (ms: number) => {
    dictation.samples(quiet(500));
    dictation.samples(voice(ms));
    dictation.samples(quiet(900));
    await flush();
  };
  return { say, transcribe };
}

describe("a take that is too long", () => {
  it("asks for the same take again, at once, with a plain message", () => {
    const state = tooLong(startTeach("sleep"));
    expect(state.takes[0]).toEqual({ status: "retry", message: TOO_LONG_MESSAGE, heard: "" });
    expect(TOO_LONG_MESSAGE).toBe("That was too long, say just the word.");
    expect(activeTake(state)).toBe(0);
    // The next take is not touched, and a hearing afterwards replaces the message.
    expect(state.takes[1].status).toBe("waiting");
    expect(hear(state, "slip", {}).state.takes[0].status).toBe("saved");
  });

  it("does nothing when no take is being recorded", () => {
    const done = startTeach("sleep");
    done.takes.forEach((take) => (take.status = "skipped"));
    expect(tooLong(done)).toBe(done);
  });

  it("is told by the microphone path as soon as a phrase over the limit ends", async () => {
    const onTooLong = vi.fn();
    const { say, transcribe } = listening(onTooLong);
    await flush();
    await say(3_500);
    expect(onTooLong).toHaveBeenCalledTimes(1);
    expect(onTooLong.mock.calls[0][0]).toBeGreaterThan(2_500);
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("is not told of a phrase within the limit", async () => {
    const onTooLong = vi.fn();
    const { say, transcribe } = listening(onTooLong);
    await flush();
    await say(1_200);
    expect(onTooLong).not.toHaveBeenCalled();
    expect(transcribe).toHaveBeenCalledTimes(1);
  });
});
