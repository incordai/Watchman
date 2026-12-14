// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const logged: string[] = [];
vi.mock("../../../shared/appLog", () => ({ appLog: (event: string, detail: string) => logged.push(`${event} ${detail}`) }));

import {
  duckMusic,
  isSpeaking,
  musicLevel,
  placeAfter,
  playMusic,
  playPrepared,
  speak,
  speechChunks,
  speechInterrupts,
  stopSpeaking,
  subscribeSpeaking,
  suspendSpeaking,
} from "./speech";
import { subscribeSpeechOutcome, type SpeechOutcome } from "./speechOutcome";
import { pcm16Samples } from "./pcm16";

/**
 * The audio output's clock and state, shared by every stand-in: speech.ts keeps the first output it made for the whole run.
 * `resumes` says whether `resume()` gets it running.
 */
const clock = { now: 0, state: "running", resumes: true };

/**
 * A WebAudio stand-in: records what was played; a sound ends when the test
 * says so. speech.ts keeps one audio output for the whole run, so every test
 * shares one record, emptied as each test starts.
 */
const played: { bytes: number; end: () => void; at?: number; duration?: number; stopped?: boolean; source?: unknown }[] = [];
/** Every volume node made, with the levels it was ramped to. */
const gains: { gain: { value: number }; ramps: number[] }[] = [];
function installAudio() {
  played.length = 0;
  clock.now = 0;
  clock.state = "running";
  clock.resumes = true;
  class FakeContext {
    get state() {
      return clock.state;
    }
    destination = {};
    createAnalyser() {
      return { fftSize: 512, connect: () => {}, getByteTimeDomainData: () => {} };
    }
    get currentTime() {
      return clock.now;
    }
    async decodeAudioData(wav: ArrayBuffer) {
      return { bytes: wav.byteLength };
    }
    createBuffer(_channels: number, length: number, rate: number) {
      return { bytes: length * 2, duration: length / rate, copyToChannel: () => {} };
    }
    /** A volume node: records each level it is ramped to (the music's dip, `duckMusic`). */
    createGain() {
      const node = {
        context: this,
        ramps: [] as number[],
        gain: {
          value: 1,
          cancelScheduledValues: () => {},
          setValueAtTime: () => {},
          linearRampToValueAtTime: (level: number) => node.ramps.push(level),
        },
        connect: (next: unknown) => next,
      };
      gains.push(node);
      return node;
    }
    createBufferSource() {
      const source = {
        buffer: null as { bytes: number; duration?: number } | null,
        onended: null as (() => void) | null,
        connect: (next?: unknown) => next,
        start: (at?: number) => played.push({ bytes: source.buffer!.bytes, at, duration: source.buffer!.duration, end: () => source.onended?.(), stopped: false, source }),
        stop: () => {
          const entry = played.find((p) => p.source === source);
          if (entry) entry.stopped = true;
          source.onended?.();
        },
      };
      return source;
    }
    async resume() {
      if (clock.resumes) clock.state = "running";
    }
  }
  vi.stubGlobal("AudioContext", FakeContext);
  return played;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
/** Waits (real time, at most a second) until `ready`: speech.ts looks at the audio clock every 20 ms or more. */
async function waitFor(ready: () => boolean) {
  for (let i = 0; i < 100 && !ready(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
}

class FakeUtterance {
  onend: (() => void) | null = null;
  onerror: ((event?: { error?: string }) => void) | null = null;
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
    // SPEC CHANGED, 2026-11-23: the next line is made once the one before it starts playing (below).
    clock.now = 0.05;
    await waitFor(() => played.length === 3);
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

describe("dance music while the owner speaks", () => {
  // The owner, 2026-11-27: "when the music is loud the stop word is not heard; I have to shout". Fails if the music does
  // not dip the moment the owner speaks, comes back during a pause between words, or never comes back.
  it("dips at once when the owner speaks, and comes back a moment after they stop", async () => {
    installAudio();
    vi.useFakeTimers();
    try {
      const music = playMusic({ duration: 30 } as unknown as AudioBuffer);
      const gain = gains.at(-1)!;
      expect(gain.gain.value, "a little below full").toBe(musicLevel(false));
      expect(musicLevel(true)).toBeLessThan(musicLevel(false));
      duckMusic(true);
      expect(gain.ramps.at(-1), "down as the owner starts").toBe(musicLevel(true));
      duckMusic(false);
      vi.advanceTimersByTime(800);
      duckMusic(true);
      duckMusic(false);
      vi.advanceTimersByTime(1000);
      expect(gain.ramps.at(-1), "a pause between words keeps it down").toBe(musicLevel(true));
      vi.advanceTimersByTime(600);
      expect(gain.ramps.at(-1), "back once they have been quiet").toBe(musicLevel(false));
      music.stop();
    } finally {
      vi.useRealTimers();
    }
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

  it("suspends playback for a page switch without bumping speechInterrupts and reports unsaid sentences", async () => {
    const played = installAudio();
    synthesize.mockReset().mockImplementation(async (text) => new ArrayBuffer(text.length));
    const suspended: string[] = [];
    const interruptsBefore = speechInterrupts();
    const done = speak("First sentence. Second sentence.", {
      source: "engine",
      onSuspend: (remaining) => suspended.push(remaining),
    });
    await settle();
    expect(played).toHaveLength(1);
    // Finish the first sentence, then suspend while the second sentence is playing.
    played[0]!.end();
    await settle();
    expect(played).toHaveLength(2);
    suspendSpeaking();
    await done;
    expect(isSpeaking()).toBe(false);
    expect(speechInterrupts()).toBe(interruptsBefore);
    expect(suspended).toEqual(["Second sentence."]);
  });

  it("does nothing where the system has no speech", async () => {
    vi.stubGlobal("speechSynthesis", undefined);
    await expect(speak("Hello.")).resolves.toBeUndefined();
    expect(isSpeaking()).toBe(false);
  });
});

/*
 * 2-WORKER PARALLEL TTS PREFETCH (eliminates audible pauses after punctuation while capping
 * concurrent requests to 2 so a long reply never floods the engine GPU).
 */
describe("a reply of several sentences in the engine's voice", () => {
  it("prefetches sentence 2 in parallel with sentence 1 while holding sentence 3 until playback advances", async () => {
    installAudio();
    streamed.mockReset().mockImplementation(() => [new Float32Array(24_000)]);
    const said = speak("First sentence here. Second one there. Third and last.", { source: "engine" });
    await settle();
    await settle();
    // Sentences 1 & 2 are synthesized in parallel (2 workers) so there is zero pause between them,
    // while sentence 3 waits until sentence 1 starts playing so the GPU is never flooded.
    expect(streamed.mock.calls.map(([text]) => text)).toEqual(["First sentence here.", "Second one there."]);
    clock.now = 0.05;
    await waitFor(() => streamed.mock.calls.length === 3);
    expect(streamed.mock.calls.map(([text]) => text)).toEqual([
      "First sentence here.",
      "Second one there.",
      "Third and last.",
    ]);
    stopSpeaking();
    await said;
    streamed.mockReset().mockImplementation(() => null);
  });
});

/*
 * WHETHER AUDIO PLAYED (the owner's Mac, 2026-11-23: a greeting never heard, and nothing in watchman.log said whether it
 * played). One `speech.audio` line per thing said: played, or the reason.
 */
describe("the log line for each thing said", () => {
  const audioLines = () => logged.filter((line) => line.startsWith("speech.audio "));
  const outcomes: SpeechOutcome[] = [];
  const off = subscribeSpeechOutcome((outcome) => outcomes.push(outcome));
  // Emptied before each: the tests above log their own lines.
  beforeEach(() => {
    logged.length = 0;
    outcomes.length = 0;
  });
  afterAll(off);

  it("says played when a line in the engine's voice played to its end", async () => {
    installAudio();
    streamed.mockReset().mockImplementation(() => [new Float32Array(2_400)]);
    const said = speak("All done.", { source: "engine", what: "reply" });
    await settle();
    await settle();
    clock.now = 1;
    await said;
    expect(audioLines()).toHaveLength(1);
    expect(audioLines()[0]).toMatch(/^speech\.audio item=\d+ what=reply source=engine result=played chars=9$/);
    expect(outcomes.map((o) => [o.what, o.result])).toEqual([["reply", "played"]]);
    streamed.mockReset().mockImplementation(() => null);
  });

  // Fails if a suspended audio output swallows the words silently: they go to the system's voice, and the line says why.
  it("names a suspended audio output, and the system's voice says the words instead", async () => {
    installAudio();
    const { spoken } = installSynth();
    clock.state = "suspended";
    clock.resumes = false;
    streamed.mockReset().mockImplementation(() => [new Float32Array(2_400)]);
    const said = speak("Hello there.", { source: "engine", what: "acknowledgement" });
    await settle();
    expect(streamed).not.toHaveBeenCalled();
    expect(spoken.map((u) => u.text)).toEqual(["Hello there."]);
    spoken[0]!.onend!();
    await said;
    expect(audioLines()).toHaveLength(1);
    expect(audioLines()[0]).toMatch(/what=acknowledgement source=system result=played .*detail=engine: Error: the audio output is suspended/);
    streamed.mockReset().mockImplementation(() => null);
  });

  it("names a system voice the system refused as blocked", async () => {
    const { spoken } = installSynth();
    const said = speak("Can you hear me?", { what: "reply" });
    spoken[0]!.onerror!({ error: "not-allowed" });
    await said;
    expect(audioLines()[0]).toMatch(/what=reply source=system result=blocked .*detail=system voice: not-allowed/);
    expect(outcomes.map((o) => o.result)).toEqual(["blocked"]);
  });

  it("names speech cut off by the owner as stopped, once", async () => {
    const played = installAudio();
    synthesize.mockReset().mockImplementation(async (text) => new ArrayBuffer(text.length));
    const said = speak("A long reply. With more after it.", { source: "engine", what: "reply" });
    await settle();
    expect(played).toHaveLength(1);
    stopSpeaking();
    await said;
    expect(audioLines()).toHaveLength(1);
    expect(audioLines()[0]).toMatch(/result=stopped/);
  });

  it("names an engine failure with no other voice to say it", async () => {
    installAudio();
    synthesize.mockReset().mockRejectedValue(new Error("the memory engine didn't answer within 30 s"));
    await speak("A notice.", { source: "engine", systemFallback: false, what: "approval" });
    expect(audioLines()[0]).toMatch(/what=approval source=engine result=engine_failed .*30 s/);
  });

  it("names a prepared line the output would not play", async () => {
    installAudio();
    clock.state = "suspended";
    clock.resumes = false;
    await playPrepared({} as AudioBuffer, "acknowledgement");
    expect(audioLines()[0]).toMatch(/what=acknowledgement source=engine result=suspended/);
  });
});
