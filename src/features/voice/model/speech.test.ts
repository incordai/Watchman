// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { isSpeaking, speak, speechChunks, stopSpeaking, subscribeSpeaking } from "./speech";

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

  it("does nothing where the system has no speech", async () => {
    vi.stubGlobal("speechSynthesis", undefined);
    await expect(speak("Hello.")).resolves.toBeUndefined();
    expect(isSpeaking()).toBe(false);
  });
});
