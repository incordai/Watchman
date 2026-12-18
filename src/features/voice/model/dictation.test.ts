// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import {
  COMMAND_PHRASE_MS,
  Dictation,
  WEB_PHRASE_MS,
  microphoneError,
  openMicrophone,
  resampleTo16k,
  SEND_WORDS,
  spokenSend,
  type OpenCapture,
} from "./dictation";
import { MAX_KEEP_WORDS, VoiceError, engineKeepWords } from "./voiceEngine";
import { VOICE_COMMANDS, commandKeepWords } from "./voiceCommands";
import { wakeWordKeepWords } from "./wakeWord";
import { SPATIAL_WAKE_KEEP_WORDS } from "../../spatial/model/spatialHudCatalog";
import { MAX_PERSONAL_PHRASES } from "./personalPhrases";
import { markWebClient, resetWebMode } from "../../../platform/web/mode";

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

describe("listening for commands only", () => {
  it("hands on a whole command, thrown away anything else, and shows no writing", async () => {
    const transcribe = vi.fn(async (_pcm: Uint8Array, _lang: string) => "something else");
    const { dictation, events } = setup(transcribe);
    dictation.start();
    await flush();
    dictation.setCommandsOnly(true);
    events.onState.mockClear();
    dictation.samples(quiet(500));
    dictation.samples(voice(1000));
    dictation.samples(quiet(900));
    await flush();
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(events.onText).not.toHaveBeenCalled();
    expect(events.onState).not.toHaveBeenCalled();
    transcribe.mockImplementation(async () => "Start.");
    dictation.samples(voice(600));
    dictation.samples(quiet(900));
    await flush();
    expect(events.onText).toHaveBeenCalledWith("Start.");
  });

  // The owner, 2026-11-17: voice commands must always work. A quiet "stop" scores like noise on the
  // engine's default model; named as a keep word it is written. Fails if command-only mode names no
  // keep words, leaves out a taught phrase, or keeps an approval phrase the owner never confirmed.
  it("names every command phrase, built in and taught, to the engine as words not to drop", async () => {
    const stored = {
      stop: { phrases: [{ phrase: "stap" }] },
      approve: { phrases: [{ phrase: "approoove" }, { phrase: "a prove", confirmed: true }] },
    };
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => (key === "watchman.voice.personalPhrases" ? JSON.stringify(stored) : null),
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    try {
      const transcribe = vi.fn(
        async (_pcm: Uint8Array, _lang: string, _prompt?: string, _cwd?: string, _keep?: readonly string[]) => "Stop.",
      );
      const { dictation, events } = setup(transcribe);
      dictation.start();
      await flush();
      dictation.setCommandsOnly(true);
      dictation.samples(quiet(500));
      dictation.samples(voice(600));
      dictation.samples(quiet(900));
      await flush();
      const keep = transcribe.mock.calls[0][4]!;
      expect(keep).toEqual(expect.arrayContaining(["stop", "turn off voice mode", "dont allow", "stap", "a prove"]));
      expect(keep).not.toContain("approoove");
      expect(keep).not.toContain("go");
      expect(events.onText).toHaveBeenCalledWith("Stop.");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fits every send word and command phrase, with every taught phrase, in what the engine accepts", () => {
    const full = Object.fromEntries(
      VOICE_COMMANDS.map((command) => [
        command,
        Array.from({ length: MAX_PERSONAL_PHRASES }, (_, i) => ({ phrase: `taught ${command} ${i}`, confirmed: true })),
      ]),
    );
    const all = [...SEND_WORDS, ...commandKeepWords(full)];
    expect(all.length).toBeLessThanOrEqual(MAX_KEEP_WORDS);
    expect(engineKeepWords(all)).toEqual(all);
  });

  it("never lets a long phrase reach the speech model", async () => {
    const { dictation, transcribe } = setup();
    dictation.start();
    await flush();
    dictation.setCommandsOnly(true);
    dictation.samples(quiet(500));
    dictation.samples(voice(COMMAND_PHRASE_MS + 500));
    dictation.samples(quiet(900));
    await flush();
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("drops what was half-heard when the listening changes", async () => {
    const { dictation, events, transcribe } = setup();
    dictation.start();
    await flush();
    dictation.samples(quiet(500));
    dictation.samples(voice(600));
    dictation.setCommandsOnly(true);
    dictation.setCommandsOnly(false);
    dictation.samples(quiet(900));
    await flush();
    expect(transcribe).not.toHaveBeenCalled();
    expect(events.onText).not.toHaveBeenCalled();
  });

  it("leaves out the room while the character's own short sound plays", async () => {
    const transcribe = vi.fn(async (_pcm: Uint8Array, _lang: string) => "hmm let's see");
    const events = { onText: vi.fn(), onState: vi.fn(), onError: vi.fn(), deaf: () => true };
    const dictation = new Dictation(events, () => "en", () => Promise.resolve({ stop: vi.fn() }), transcribe);
    dictation.start();
    await flush();
    dictation.samples(voice(1000));
    dictation.samples(quiet(900));
    await flush();
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("drops a noise the speech model wrote a filler word for, and types a sentence that starts with one", async () => {
    // The owner, 2026-11-11: with nobody talking, "yeah" and "ha" were typed.
    const transcribe = vi.fn(async (_pcm: Uint8Array, _lang: string) => "Yeah.");
    const { dictation, events } = setup(transcribe);
    dictation.start();
    await flush();
    dictation.samples(quiet(500));
    dictation.samples(voice(1000));
    dictation.samples(quiet(900));
    await flush();
    expect(transcribe).toHaveBeenCalled();
    expect(events.onText).not.toHaveBeenCalled();
    transcribe.mockImplementation(async () => "Yeah, go ahead and fix the parser.");
    dictation.samples(voice(1500));
    dictation.samples(quiet(900));
    await flush();
    expect(events.onText).toHaveBeenCalledWith("Yeah, go ahead and fix the parser.");
  });

  it("drops a lone word with no sentence near it in hands-free, but keeps a plain answer and a send word", async () => {
    // The owner, 2026-11-11: "I'm" alone was typed and sent.
    const transcribe = vi.fn(async (_pcm: Uint8Array, _lang: string) => "I'm");
    const events = { onText: vi.fn(), onState: vi.fn(), onError: vi.fn(), commandWords: () => true };
    const dictation = new Dictation(events, () => "en", () => Promise.resolve({ stop: vi.fn() }), transcribe);
    dictation.start();
    await flush();
    dictation.samples(quiet(500));
    dictation.samples(voice(600));
    dictation.samples(quiet(900));
    await flush();
    expect(events.onText).not.toHaveBeenCalled();
    transcribe.mockImplementation(async () => "Yes.");
    dictation.samples(voice(600));
    dictation.samples(quiet(900));
    await flush();
    expect(events.onText).toHaveBeenCalledWith("Yes.");
  });

  it("types a lone command as a word when commands mean nothing here (plain dictation)", async () => {
    const { dictation, events, transcribe } = setup(vi.fn(async (_pcm: Uint8Array, _lang: string) => "Stop."));
    dictation.start();
    await flush();
    dictation.samples(quiet(500));
    dictation.samples(voice(1000));
    dictation.samples(quiet(900));
    await flush();
    expect(transcribe).toHaveBeenCalled();
    expect(events.onText).toHaveBeenCalledWith("Stop.");
  });
});

describe("dictation", () => {
  it("reports how loud the microphone is, block by block, for the voice mode", async () => {
    const levels: number[] = [];
    const dictation = new Dictation(
      { onText: vi.fn(), onState: vi.fn(), onError: vi.fn(), onLevel: (level) => levels.push(level) },
      () => "en",
      () => Promise.resolve({ stop: vi.fn() }),
      vi.fn(() => Promise.resolve("hello there")),
    );
    dictation.start();
    await flush();
    dictation.samples(quiet(100));
    dictation.samples(voice(100));
    expect(levels).toHaveLength(2);
    expect(levels[0]).toBe(0);
    expect(levels[1]).toBeGreaterThan(0.5);
    expect(levels[1]).toBeLessThanOrEqual(1);
  });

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
    // The model is told to expect the spoken send words.
    expect(transcribe.mock.calls[0][2]).toBe("Send. Go. Submit.");
    expect(events.onText).toHaveBeenCalledWith("hello there");
  });

  // The owner, 2026-11-15 ("pool" written "poll"). Fails if the open project's folder does not reach
  // the engine with the phrase, or the send words are lost beside it.
  it("names the open project's folder with each phrase", async () => {
    const transcribe = vi.fn((_pcm: Uint8Array, _lang: string, _prompt?: string, _cwd?: string) => Promise.resolve("rack the pool balls"));
    const events = { onText: vi.fn(), onState: vi.fn(), onError: vi.fn() };
    const open: OpenCapture = () => Promise.resolve({ stop: vi.fn() });
    const dictation = new Dictation(events, () => "en", open, transcribe, () => "/w/pool-hall");
    dictation.start();
    await flush();
    dictation.samples(quiet(500));
    dictation.samples(voice(1000));
    dictation.samples(quiet(900));
    await flush();
    expect(transcribe.mock.calls[0].slice(1)).toEqual(["en", "Send. Go. Submit.", "/w/pool-hall", SEND_WORDS]);
  });

  // The owner, 2026-11-17: a lone "go" in voice mode scored inside the engine's noise range and the
  // engine dropped it, so nothing was sent. Fails if a dictated phrase does not name the send words
  // as the engine's keep words, in the mic button's dictation and in hands-free alike.
  it("names the send words to the engine as words it must not drop as noise", async () => {
    for (const commandWords of [false, true]) {
      const transcribe = vi.fn((_pcm: Uint8Array, _lang: string, _prompt?: string, _cwd?: string, _keep?: readonly string[]) =>
        Promise.resolve("Go."),
      );
      const events = { onText: vi.fn(), onState: vi.fn(), onError: vi.fn(), commandWords: () => commandWords };
      const dictation = new Dictation(events, () => "en", () => Promise.resolve({ stop: vi.fn() }), transcribe);
      dictation.start();
      await flush();
      dictation.samples(quiet(500));
      dictation.samples(voice(1000));
      dictation.samples(quiet(900));
      await flush();
      await flush();
      const keep = transcribe.mock.calls[0][4];
      expect(keep, `hands-free ${commandWords}`).toEqual(expect.arrayContaining(["go", "send"]));
      // Hands-free also runs Spatial Air-Menu triggers, voice commands & wake phrases: keep them too.
      if (commandWords) {
        expect(keep).toEqual([...SEND_WORDS, ...SPATIAL_WAKE_KEEP_WORDS, ...commandKeepWords(), ...wakeWordKeepWords()]);
      } else expect(keep).toEqual(SEND_WORDS);
      expect(events.onText, `hands-free ${commandWords}`).toHaveBeenCalledWith("Go.");
      dictation.abort();
    }
  });

  // The engine compares whole phrases with these words, lowercased and stripped of punctuation;
  // each must be one dictation itself sends on, or the engine keeps a word that then types.
  it("keeps as send words only words that send, short and plain", () => {
    expect(SEND_WORDS).toEqual(expect.arrayContaining(["go", "go ahead", "send", "send it", "send now", "submit", "enter", "sand"]));
    expect(SEND_WORDS.length).toBeLessThanOrEqual(20);
    for (const word of SEND_WORDS) {
      expect(word, word).toMatch(/^[a-z]+(?: [a-z]+)?$/);
      expect(spokenSend(word), word).toEqual({ text: "", send: true });
      expect(spokenSend(`${word[0].toUpperCase()}${word.slice(1)}.`), word).toEqual({ text: "", send: true });
    }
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

  it("hears a quick send word said on its own after a pause", async () => {
    // The lone word is heard alone, then again after "Fix the build.".
    const heard = ["Fix the build.", "Go.", "Fix the build. Go."];
    const { dictation, events } = setup(vi.fn(() => Promise.resolve(heard.shift()!)));
    dictation.start();
    await flush();
    dictation.samples(quiet(500));
    dictation.samples(voice(1000));
    dictation.samples(quiet(900));
    dictation.samples(voice(130));
    dictation.samples(quiet(900));
    await flush();
    await flush();
    expect(events.onText.mock.calls).toEqual([["Fix the build."], ["Go."]]);
  });

  it("hears a lone word again after the sentence before it, as the model needs", async () => {
    // The owner's recording: alone, their "send" came back "Chen"; joined after
    // the sentence before it, "This is like a new test. Send!".
    const heard = ["This is like a new test.", "Chen", "This is like a new test. Send!"];
    const { dictation, events, transcribe } = setup(vi.fn(() => Promise.resolve(heard.shift()!)));
    dictation.start();
    await flush();
    dictation.samples(quiet(500));
    dictation.samples(voice(1500));
    dictation.samples(quiet(900));
    dictation.samples(voice(400));
    dictation.samples(quiet(900));
    for (let i = 0; i < 4; i++) await flush();
    expect(events.onText.mock.calls).toEqual([["This is like a new test."], ["Send!"]]);
    const [sentence, word, joined] = transcribe.mock.calls.map(([pcm]) => pcm.length);
    expect(joined).toBeGreaterThan(sentence + word);
  });

  it("types nothing for a lone word the model hears differently in context", async () => {
    // The owner's quiet clip: "Ciao!" alone, and the whole thing re-heard as
    // "What happened?" after the sentence before it — a guess, not words.
    const heard = ["The people who are watching this, they don't want to be seen.", "Ciao!", "What happened?"];
    const { dictation, events } = setup(vi.fn(() => Promise.resolve(heard.shift()!)));
    dictation.start();
    await flush();
    dictation.samples(quiet(500));
    dictation.samples(voice(1500));
    dictation.samples(quiet(900));
    dictation.samples(voice(400));
    dictation.samples(quiet(900));
    for (let i = 0; i < 4; i++) await flush();
    expect(events.onText.mock.calls).toEqual([["The people who are watching this, they don't want to be seen."]]);
  });

  // The owner, 2026-11-17: send words must always work. Joined after the sentence before it, a lone
  // "go" scored low as a whole comes back from the engine as its last phrase alone ("Go."), or the
  // words no longer line up; a send word as the last phrase is still the lone word. Fails if the
  // joined hearing names no keep words, or a send word ending it is thrown away as a guess.
  it("keeps a send word that ends the hearing in context, even when the words no longer line up", async () => {
    for (const joined of ["Go.", "Fix the whole build now. Go.", "Fix the build. Send it!"]) {
      const heard = ["Fix the build.", "Go.", joined];
      const { dictation, events, transcribe } = setup(vi.fn(() => Promise.resolve(heard.shift()!)));
      dictation.start();
      await flush();
      dictation.samples(quiet(500));
      dictation.samples(voice(1000));
      dictation.samples(quiet(900));
      dictation.samples(voice(130));
      dictation.samples(quiet(900));
      for (let i = 0; i < 4; i++) await flush();
      expect(transcribe.mock.calls[2][4], joined).toEqual(SEND_WORDS);
      expect(events.onText.mock.calls, joined).toEqual([["Fix the build."], [joined.split(/(?<=[.!?])\s+/).pop()]]);
      dictation.abort();
    }
  });

  it("still types nothing when the hearing in context ends in no send word", async () => {
    for (const joined of ["", "The.", "Fix the build, go home."]) {
      const heard = ["Fix the build.", "Go.", joined];
      const { dictation, events } = setup(vi.fn(() => Promise.resolve(heard.shift()!)));
      dictation.start();
      await flush();
      dictation.samples(quiet(500));
      dictation.samples(voice(1000));
      dictation.samples(quiet(900));
      dictation.samples(voice(130));
      dictation.samples(quiet(900));
      for (let i = 0; i < 4; i++) await flush();
      expect(events.onText.mock.calls, joined).toEqual([["Fix the build."]]);
      dictation.abort();
    }
  });

  it("types a lone word as heard when there is no sentence before it", async () => {
    const { dictation, events, transcribe } = setup(vi.fn(() => Promise.resolve("Yes.")));
    dictation.start();
    await flush();
    dictation.samples(quiet(500));
    dictation.samples(voice(400));
    dictation.samples(quiet(900));
    await flush();
    await flush();
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(events.onText.mock.calls).toEqual([["Yes."]]);
  });

  it("types nothing for a short sound that is not a send word", async () => {
    const { dictation, events, transcribe } = setup(vi.fn(() => Promise.resolve("Thank you.")));
    dictation.start();
    await flush();
    dictation.samples(quiet(500));
    dictation.samples(voice(130));
    dictation.samples(quiet(900));
    await flush();
    await flush();
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(events.onText).not.toHaveBeenCalled();
  });

  it("splits a spoken send off the end", () => {
    expect(spokenSend("fix the build send")).toEqual({ text: "fix the build", send: true });
    expect(spokenSend("Go.")).toEqual({ text: "", send: true });
    expect(spokenSend("send the email to Sam")).toEqual({ text: "send the email to Sam", send: false });
  });

  it("sends on go, go ahead, send it, send now, submit and enter said on their own", () => {
    for (const word of ["Go.", "go", "Go ahead.", "Send it.", "send now", "Submit.", "Enter!", "SEND"]) {
      expect(spokenSend(word), word).toEqual({ text: "", send: true });
    }
  });

  it("sends on a send word that is its own last sentence", () => {
    expect(spokenSend("Fix the build. Go.")).toEqual({ text: "Fix the build.", send: true });
    expect(spokenSend("Run the tests again? Go ahead.")).toEqual({ text: "Run the tests again?", send: true });
    expect(spokenSend("Add a test. Send it.")).toEqual({ text: "Add a test.", send: true });
  });

  it("reads what the engine wrote for each, heard from generated speech (2026-10-16)", () => {
    const heard: [string, { text: string; send: boolean }][] = [
      ["Go.", { text: "", send: true }],
      ["Go ahead.", { text: "", send: true }],
      ["Send it.", { text: "", send: true }],
      ["Send now.", { text: "", send: true }],
      ["Submit.", { text: "", send: true }],
      ["Fix the build. Go!", { text: "Fix the build.", send: true }],
      ["Fix the build send.", { text: "Fix the build", send: true }],
      ["Let's go.", { text: "Let's go.", send: false }],
      ["Where did it go?", { text: "Where did it go?", send: false }],
      ["Press Enter.", { text: "Press Enter.", send: false }],
    ];
    for (const [text, expected] of heard) expect(spokenSend(text), text).toEqual(expected);
  });

  it("types a sentence that only ends in one of the words", () => {
    for (const said of [
      "let's go",
      "Where did it go?",
      "Ready to go.",
      "press enter",
      "Hit enter.",
      "the form is ready to submit",
      "write the email I want to send",
      "Go to the settings page",
      "send the logs to the team",
    ]) {
      expect(spokenSend(said), said).toEqual({ text: said, send: false });
    }
  });

  it("keeps every phrase from a phone small enough for the phone link's 1 MiB frame", async () => {
    markWebClient();
    try {
      const { dictation, transcribe } = setup();
      dictation.start();
      await flush();
      for (let i = 0; i < 25; i++) dictation.samples(voice(1000)); // 25 s without a pause
      dictation.stop();
      await flush();
      await flush();
      const sizes = transcribe.mock.calls.map(([pcm]) => pcm.length);
      expect(sizes.length).toBeGreaterThan(1);
      // The WAV goes base64 into the request, and base64 again in the sealed frame.
      for (const bytes of sizes) expect(((bytes + 44) * 16) / 9 + 4096).toBeLessThan(1024 * 1024);
      expect(Math.max(...sizes) / 2 / RATE).toBeLessThanOrEqual(WEB_PHRASE_MS / 1000 + 0.1);
    } finally {
      resetWebMode();
    }
  });

  it("resamples a phone's 48 kHz microphone to the model's 16 kHz", () => {
    const from = 48_000;
    const tone = Float32Array.from({ length: 4800 }, (_, i) => Math.sin((2 * Math.PI * 300 * i) / from));
    const out = resampleTo16k(tone, from);
    expect(out.length).toBe(1600);
    for (const i of [0, 37, 800, 1599]) {
      expect(out[i]).toBeCloseTo(Math.sin((2 * Math.PI * 300 * i) / RATE), 2);
    }
  });

  it("opens a microphone the way iOS Safari offers it: no 16 kHz context, suspended, at 48 kHz", async () => {
    const resume = vi.fn(async () => {});
    const modules: string[] = [];
    let port: { onmessage: ((event: { data: Float32Array }) => void) | null } = { onmessage: null };
    class FakeContext {
      state = "suspended";
      sampleRate = 48_000;
      resume = resume;
      audioWorklet = { addModule: async (url: string) => void modules.push(url) };
      constructor(options?: { sampleRate?: number }) {
        if (options?.sampleRate) throw new DOMException("rate", "NotSupportedError");
      }
      createMediaStreamSource() {
        return { connect: () => {} };
      }
      close = async () => {};
    }
    class FakeNode {
      port = (port = { onmessage: null });
    }
    vi.stubGlobal("AudioContext", FakeContext);
    vi.stubGlobal("AudioWorkletNode", FakeNode);
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) },
    });
    try {
      const heard: number[] = [];
      await openMicrophone((samples) => heard.push(samples.length));
      port.onmessage?.({ data: new Float32Array(480) });
      expect(resume).toHaveBeenCalled();
      expect(modules[0]).toMatch(/voice\/mic-worklet\.js$/);
      expect(heard).toEqual([160]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("says why a plain-http page has no microphone, and words a refusal for a browser", async () => {
    vi.stubGlobal("navigator", {});
    try {
      const refused = await openMicrophone(() => {}).catch((reason: unknown) => reason);
      expect(microphoneError(refused)).toMatch(/secure \(https\) page/);
    } finally {
      vi.unstubAllGlobals();
    }
    markWebClient();
    try {
      expect(microphoneError({ name: "NotAllowedError" })).toMatch(/browser's site settings/);
    } finally {
      resetWebMode();
    }
  });

  it("takes a lone 'Sand.' — the engine's hearing of 'send' said alone — as send", () => {
    expect(spokenSend("Sand.")).toEqual({ text: "", send: true });
    expect(spokenSend("put it in the sand")).toEqual({ text: "put it in the sand", send: false });
  });

  it("stops stale async captures if start/stop/start overlap before getUserMedia resolves", async () => {
    const resolvers: Array<(cap: { stop: () => void }) => void> = [];
    const callbacks: Array<(samples: Float32Array) => void> = [];
    const stop1 = vi.fn();
    const stop2 = vi.fn();
    const levels: number[] = [];

    const dictation = new Dictation(
      {
        onText: () => {},
        onState: () => {},
        onError: () => {},
        onLevel: (lvl) => levels.push(lvl),
      },
      () => "en",
      (onSamples) => {
        callbacks.push(onSamples);
        return new Promise((resolve) => {
          resolvers.push(resolve);
        });
      },
      async () => "",
    );

    dictation.start();
    dictation.stop();
    dictation.start();

    expect(resolvers).toHaveLength(2);
    resolvers[0]!({ stop: stop1 });
    resolvers[1]!({ stop: stop2 });
    await Promise.resolve();
    await Promise.resolve();

    expect(stop1).toHaveBeenCalledTimes(1);
    expect(stop2).not.toHaveBeenCalled();

    // Stale callback #1 must be ignored; only active callback #2 feeds samples.
    callbacks[0]!(new Float32Array([0.5, 0.5]));
    expect(levels).toHaveLength(0);
    callbacks[1]!(new Float32Array([0.5, 0.5]));
    expect(levels).toHaveLength(1);

    dictation.stop();
    expect(stop2).toHaveBeenCalledTimes(1);
  });
});
