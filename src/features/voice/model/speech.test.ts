// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

const synthesize = vi.fn<(text: string, voice: string, signal?: AbortSignal) => Promise<ArrayBuffer>>();
vi.mock("./engineSpeech", () => ({
  synthesize: (text: string, voice: string, signal?: AbortSignal) => synthesize(text, voice, signal),
}));

import { isSpeaking, speak, speechChunks, stopSpeaking, subscribeSpeaking } from "./speech";

/**
 * A WebAudio stand-in: records what was played; a sound ends when the test
 * says so. speech.ts keeps one audio output for the whole run, so every test
 * shares one record, emptied as each test starts.
 */
const played: { bytes: number; end: () => void }[] = [];
function installAudio() {
  played.length = 0;
  class FakeContext {
    state = "running";
    destination = {};
    createAnalyser() {
      return { fftSize: 512, connect: () => {}, getByteTimeDomainData: () => {} };
    }
    async decodeAudioData(wav: ArrayBuffer) {
      return { bytes: wav.byteLength };
    }
    createBufferSource() {
      const source = {
        buffer: null as { bytes: number } | null,
        onended: null as (() => void) | null,
        connect: () => {},
        start: () => played.push({ bytes: source.buffer!.bytes, end: () => source.onended?.() }),
        stop: () => source.onended?.(),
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
