// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

const synthesize = vi.fn<(text: string, voice: string, signal?: AbortSignal) => Promise<ArrayBuffer>>();
/**
 * The engine's streamed pieces per line. Spec change (2026-11-10): speech streams first; by default
 * this engine has no streaming route (404), so the tests below the stream's own exercise the
 * whole-sentence path it falls back to.
 */
const streamed = vi.fn<(text: string) => Float32Array[] | null>(() => null);
vi.mock("./engineSpeech", () => {
  class EngineSpeakError extends Error {
    constructor(
      message: string,
      readonly status: number,
    ) {
      super(message);
    }
  }
  return {
    ENGINE_SAMPLE_RATE: 24_000,
    EngineSpeakError,
    synthesize: (text: string, voice: string, signal?: AbortSignal) => synthesize(text, voice, signal),
    async *synthesizeStream(text: string) {
      const pieces = streamed(text);
      if (!pieces) throw new EngineSpeakError("no streaming route", 404);
      for (const piece of pieces) yield piece;
    },
  };
});

import { isSpeaking, placeAfter, speak, speechChunks, stopSpeaking, subscribeSpeaking } from "./speech";
import { pcm16Samples } from "./pcm16";

/**
 * A WebAudio stand-in: records what was played; a sound ends when the test
 * says so. speech.ts keeps one audio output for the whole run, so every test
 * shares one record, emptied as each test starts.
 */
const played: { bytes: number; end: () => void; at?: number; duration?: number; stopped?: boolean; source?: unknown }[] = [];
function installAudio() {
  played.length = 0;
  class FakeContext {
    state = "running";
    destination = {};
    createAnalyser() {
      return { fftSize: 512, connect: () => {}, getByteTimeDomainData: () => {} };
    }
    currentTime = 0;
    async decodeAudioData(wav: ArrayBuffer) {
      return { bytes: wav.byteLength };
    }
    createBuffer(_channels: number, length: number, rate: number) {
      return { bytes: length * 2, duration: length / rate, copyToChannel: () => {} };
    }
    createBufferSource() {
      const source = {
        buffer: null as { bytes: number; duration?: number } | null,
        onended: null as (() => void) | null,
        connect: () => {},
        start: (at?: number) => played.push({ bytes: source.buffer!.bytes, at, duration: source.buffer!.duration, end: () => source.onended?.(), stopped: false, source }),
        stop: () => {
          const entry = played.find((p) => p.source === source);
          if (entry) entry.stopped = true;
          source.onended?.();
        },
      };
      return source;
    }
    async resume() {}
  }
  vi.stubGlobal("AudioContext", FakeContext);
  return played;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

class FakeUtterance {
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  voice: unknown = null;
  lang = "";
  constructor(public text: string) {}
}

function installSynth() {
  const spoken: FakeUtterance[] = [];
  const synth = {
    speak: vi.fn((u: FakeUtterance) => spoken.push(u)),
    cancel: vi.fn(),
    getVoices: () => [{ name: "Zira" }, { name: "David" }],
  };
  vi.stubGlobal("speechSynthesis", synth);
  vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
  return { synth, spoken };
}

afterEach(() => {
  stopSpeaking();
  vi.unstubAllGlobals();
});

/**
 * The owner, 2026-11-10: "voice should be streaming, not stopping and processing every line". The
 * engine's pieces are placed on one timeline back to back, across lines, from the first piece.
 */
describe("streamed speech", () => {
  it("places every piece of every line right where the last one ends", async () => {
    installAudio();
    const piece = (seconds: number) => new Float32Array(Math.round(seconds * 24_000));
    streamed.mockImplementation((text) => (text.startsWith("One") ? [piece(0.5), piece(0.25)] : [piece(1)]));
    const told: string[] = [];
    const said = speak("One line here. Two line there.", { source: "engine", onPart: (part) => told.push(part) });
    await settle();
    await settle();
    expect(played.map((p) => p.at)).toEqual([0.05, 0.55, 0.8]);
    expect(played.map((p) => p.duration)).toEqual([0.5, 0.25, 1]);
    expect(told).toEqual(["One line here.", "Two line there."]);
    stopSpeaking();
    await said;
    streamed.mockReset();
    streamed.mockImplementation(() => null);
  });

  it("stops every piece already placed", async () => {
    installAudio();
    streamed.mockImplementation(() => [new Float32Array(24_000), new Float32Array(24_000)]);
    const said = speak("Stop me now.", { source: "engine" });
    await settle();
    await settle();
    expect(played.length).toBe(2);
    stopSpeaking();
    await said;
    expect(played.every((p) => p.stopped)).toBe(true);
    streamed.mockImplementation(() => null);
  });

  it("starts a piece a moment from now when the timeline ran dry, never in the past", () => {
    expect(placeAfter(0, 3, 1)).toEqual({ start: 3.05, end: 4.05 });
    expect(placeAfter(5, 3, 1)).toEqual({ start: 5, end: 6 });
  });

  it("turns 16-bit PCM into samples, carrying a byte split across network chunks", () => {
    const first = pcm16Samples(new Uint8Array([0x00, 0x40, 0x00]), null);
    expect(Array.from(first.samples)).toEqual([0.5]);
    expect(first.rest && Array.from(first.rest)).toEqual([0x00]);
    const second = pcm16Samples(new Uint8Array([0xc0]), first.rest);
    expect(Array.from(second.samples)).toEqual([-0.5]);
    expect(second.rest).toBeNull();
  });
});

describe("speechChunks", () => {
  it("groups whole sentences under the limit", () => {
    expect(speechChunks("One. Two. Three.", 10)).toEqual(["One. Two.", "Three."]);
  });
});

describe("speak", () => {
  it("speaks every chunk with the chosen voice and reports when it is done", async () => {
    const { spoken } = installSynth();
    const states: boolean[] = [];
    const off = subscribeSpeaking((now) => states.push(now));
    const done = speak("First. Second.", { voiceName: "David" });
    expect(isSpeaking()).toBe(true);
    expect(spoken.map((u) => u.text)).toEqual(["First. Second."]);
    expect(spoken[0]!.voice).toEqual({ name: "David" });
    spoken[0]!.onend!();
    await done;
    expect(isSpeaking()).toBe(false);
    expect(states).toEqual([true, false]);
    off();
  });

  it("stops at once and resolves the stopped run", async () => {
    const { synth } = installSynth();
    const done = speak("Something long to say.");
    stopSpeaking();
    expect(synth.cancel).toHaveBeenCalled();
    expect(isSpeaking()).toBe(false);
    await expect(Promise.race([done, Promise.resolve("pending")])).resolves.toBe("pending");
  });

  it("speaks in the engine's voice a sentence at a time, the next made while one plays", async () => {
    const played = installAudio();
    synthesize.mockReset().mockImplementation(async (text) => new ArrayBuffer(text.length));
    const states: boolean[] = [];
    const off = subscribeSpeaking((now) => states.push(now));
    const done = speak("I fixed it. Shall I deploy?", { source: "engine", engineVoice: "bf_emma" });
    await settle();
    // The first sentence plays; the second is already being made.
    expect(played.map((p) => p.bytes)).toEqual(["I fixed it.".length]);
    expect(synthesize.mock.calls.map(([text, voice]) => [text, voice])).toEqual([
      ["I fixed it.", "bf_emma"],
      ["Shall I deploy?", "bf_emma"],
    ]);
    played[0]!.end();
    await settle();
    expect(played.map((p) => p.bytes)).toEqual(["I fixed it.".length, "Shall I deploy?".length]);
    expect(isSpeaking()).toBe(true);
    played[1]!.end();
    await done;
    expect(states).toEqual([true, false]);
    off();
  });

  it("says the rest in the system's voice when the engine cannot speak", async () => {
    installAudio();
    const { spoken } = installSynth();
    synthesize.mockReset().mockRejectedValue(new Error("the engine could not speak (503)"));
    const done = speak("One. Two.", { source: "engine" });
    await settle();
    expect(spoken.map((u) => u.text)).toEqual(["One. Two."]);
    spoken[0]!.onend!();
    await done;
    expect(isSpeaking()).toBe(false);
  });

  it("cuts the engine's voice off at once on stop", async () => {
    const played = installAudio();
    synthesize.mockReset().mockImplementation(async (text) => new ArrayBuffer(text.length));
    const done = speak("A long reply. With more after it.", { source: "engine" });
    await settle();
    expect(played).toHaveLength(1);
    stopSpeaking();
    await done;
    expect(isSpeaking()).toBe(false);
    await settle();
    // Nothing more is played after the stop.
    expect(played).toHaveLength(1);
  });

  it("does nothing where the system has no speech", async () => {
    vi.stubGlobal("speechSynthesis", undefined);
    await expect(speak("Hello.")).resolves.toBeUndefined();
    expect(isSpeaking()).toBe(false);
  });
});
