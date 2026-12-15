// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMAND_PROMPT } from "./voiceCommands";
import { Dictation, type OpenCapture } from "./dictation";
import { addPersonalPhrase } from "./personalPhrases";

const logged = vi.hoisted(() => [] as { event: string; detail: string }[]);
vi.mock("../../../shared/appLog", () => ({
  appLog: (event: string, detail = "") => void logged.push({ event, detail }),
}));

const RATE = 16_000;
const len = (ms: number) => Math.round((RATE * ms) / 1000);
const voice = (ms: number) =>
  Float32Array.from({ length: len(ms) }, (_, i) => {
    const t = (2 * Math.PI * 150 * i) / RATE;
    return 0.2 * (Math.sin(t) + 0.5 * Math.sin(2 * t) + 0.3 * Math.sin(3 * t));
  });
const quiet = (ms: number) => new Float32Array(len(ms));
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function fakeStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

function commandMode(heard: string, extra: { onHeard?: (text: string, ms: number) => void } = {}) {
  const transcribe = vi.fn(async (_pcm: Uint8Array, _lang: string, _prompt?: string) => heard);
  const events = { onText: vi.fn(), onState: vi.fn(), onError: vi.fn(), ...extra };
  const open: OpenCapture = () => Promise.resolve({ stop: vi.fn() });
  const dictation = new Dictation(events, () => "en", open, transcribe);
  dictation.start();
  dictation.setCommandsOnly(true);
  const say = async (ms = 700) => {
    dictation.samples(quiet(500));
    dictation.samples(voice(ms));
    dictation.samples(quiet(900));
    await flush();
  };
  return { dictation, events, transcribe, say };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", fakeStorage());
  logged.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

describe("command mode with taught phrases", () => {
  it("hands on a phrase the owner taught, and hears it with the commands' word hint", async () => {
    addPersonalPhrase("sleep", "slip");
    const { events, transcribe, say } = commandMode("Slip.");
    await flush();
    await say();
    expect(transcribe.mock.calls[0][2]).toContain(COMMAND_PROMPT);
    expect(events.onText).toHaveBeenCalledWith("Slip.");
    expect(logged).toEqual([]);
  });

  it("throws away the same word when it was not taught", async () => {
    const { events, say } = commandMode("Slip.");
    await flush();
    await say();
    expect(events.onText).not.toHaveBeenCalled();
  });
});

describe("a short phrase in command mode that matched nothing", () => {
  it("is logged on this device with what was heard and its length, and no audio", async () => {
    const { say } = commandMode("Sleeping now please");
    await flush();
    await say(700);
    expect(logged).toHaveLength(1);
    expect(logged[0].event).toBe("voice.command_miss");
    expect(logged[0].detail).toMatch(/^ms=\d+ speech=\d+ chars=19 heard="Sleeping now please"$/);
    // The phrase holds the 300 ms before the voice, the voice, and the 700 ms pause after it.
    const ms = Number(/ms=(\d+)/.exec(logged[0].detail)![1]);
    expect(ms).toBeGreaterThan(700);
    expect(ms).toBeLessThan(2_500);
    // The speech itself is the 700 ms, to a frame.
    const speech = Number(/speech=(\d+)/.exec(logged[0].detail)![1]);
    expect(speech).toBeGreaterThanOrEqual(660);
    expect(speech).toBeLessThanOrEqual(750);
  });

  it("is not logged when it was a command", async () => {
    const { say } = commandMode("Stop.");
    await flush();
    await say();
    expect(logged).toEqual([]);
  });

  it("is logged when the model heard nothing at all, with an empty text", async () => {
    const { say } = commandMode("");
    await flush();
    await say();
    expect(logged).toHaveLength(1);
    expect(logged[0].detail).toMatch(/chars=0 heard=""/);
  });

  it("is left to the teaching popup when it listens for what was heard", async () => {
    const onHeard = vi.fn();
    const { say } = commandMode("Slep", { onHeard });
    await flush();
    await say();
    expect(onHeard).toHaveBeenCalledTimes(1);
    expect(onHeard.mock.calls[0][0]).toBe("Slep");
    expect(onHeard.mock.calls[0][1]).toBeGreaterThan(700);
    expect(logged).toEqual([]);
  });
});

describe("how long a command may take to say", () => {
  it("logs a long phrase that is not looked at, by its lengths only", async () => {
    const { say, transcribe } = commandMode("a long sentence about nothing");
    await flush();
    await say(3_500);
    expect(transcribe).not.toHaveBeenCalled();
    expect(logged).toHaveLength(1);
    expect(logged[0].event).toBe("voice.command_miss");
    expect(logged[0].detail).toMatch(/^ms=\d+ speech=3[45]\d\d dropped=too_long$/);
  });

  it("hears a slow command: the pre-roll and the pause after it do not count against the limit", async () => {
    // 2.2 s of speaking; with the 300 ms before it and the 700 ms pause the phrase is over 3 s.
    const { say, transcribe, events } = commandMode("Turn off voice mode");
    await flush();
    await say(2_200);
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(events.onText).toHaveBeenCalledWith("Turn off voice mode");
    expect(logged).toEqual([]);
  });
});
