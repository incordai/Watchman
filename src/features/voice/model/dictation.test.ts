import { describe, expect, it, vi } from "vitest";
import { Dictation, microphoneError, spokenSend, type OpenCapture } from "./dictation";
import { VoiceError } from "./voiceEngine";

const RATE = 16_000;
const len = (ms: number) => Math.round((RATE * ms) / 1000);
const voice = (ms: number) =>
  Float32Array.from({ length: len(ms) }, (_, i) => {
    const t = (2 * Math.PI * 150 * i) / RATE;
    return 0.2 * (Math.sin(t) + 0.5 * Math.sin(2 * t) + 0.3 * Math.sin(3 * t));
  });
const quiet = (ms: number) => new Float32Array(len(ms));
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(transcribe = vi.fn((_pcm: Uint8Array, _lang: string) => Promise.resolve("hello there"))) {
  const events = { onText: vi.fn(), onState: vi.fn(), onError: vi.fn() };
  const stopMic = vi.fn();
  const open: OpenCapture = () => Promise.resolve({ stop: stopMic });
  const dictation = new Dictation(events, () => "en", open, transcribe);
  return { dictation, events, stopMic, transcribe };
}

describe("dictation", () => {
  it("types each spoken phrase once the speaker pauses", async () => {
    const { dictation, events, transcribe } = setup();
    dictation.start();
    await flush();
    dictation.samples(quiet(500));
    dictation.samples(voice(1000));
    dictation.samples(quiet(900));
    await flush();
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(transcribe.mock.calls[0][1]).toBe("en");
    expect(events.onText).toHaveBeenCalledWith("hello there");
  });

  it("sends the phrase still going when stopped, then closes the microphone", async () => {
    const { dictation, events, stopMic } = setup();
    dictation.start();
    await flush();
    dictation.samples(voice(800));
    dictation.stop();
    await flush();
    await flush();
    expect(stopMic).toHaveBeenCalled();
    expect(events.onText).toHaveBeenCalledTimes(1);
    expect(events.onState).toHaveBeenLastCalledWith("idle");
  });

  it("types nothing for a caption the model writes over silence", async () => {
    const { dictation, events } = setup(vi.fn(() => Promise.resolve("[BLANK_AUDIO]")));
    dictation.start();
    await flush();
    dictation.samples(voice(800));
    dictation.stop();
    await flush();
    await flush();
    expect(events.onText).not.toHaveBeenCalled();
  });

  it("says why when the engine cannot transcribe, and stops", async () => {
    const failing = vi.fn(() => Promise.reject(new VoiceError("not-installed", "Get the voice model")));
    const { dictation, events, stopMic } = setup(failing);
    dictation.start();
    await flush();
    dictation.samples(voice(800));
    dictation.samples(quiet(900));
    await flush();
    await flush();
    expect(events.onError).toHaveBeenCalledWith("Get the voice model");
    expect(stopMic).toHaveBeenCalled();
  });

  it("names a refused or missing microphone", () => {
    expect(microphoneError({ name: "NotAllowedError" })).toMatch(/privacy settings/);
    expect(microphoneError({ name: "NotFoundError" })).toMatch(/No microphone/);
  });

  it("splits a spoken send off the end", () => {
    expect(spokenSend("fix the build send")).toEqual({ text: "fix the build", send: true });
    expect(spokenSend("Go.")).toEqual({ text: "", send: true });
    expect(spokenSend("send the email to Sam")).toEqual({ text: "send the email to Sam", send: false });
  });
});
