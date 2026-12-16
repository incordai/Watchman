// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import { Dictation, spokenSend, type OpenCapture } from "./dictation";
import { VoiceRouter } from "./voiceRouter";

const RATE = 16_000;
const len = (ms: number) => Math.round((RATE * ms) / 1000);
const voice = (ms: number) =>
  Float32Array.from({ length: len(ms) }, (_, i) => {
    const t = (2 * Math.PI * 150 * i) / RATE;
    return 0.2 * (Math.sin(t) + 0.5 * Math.sin(2 * t) + 0.3 * Math.sin(3 * t));
  });
const quiet = (ms: number) => new Float32Array(len(ms));
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The real router on the real dictation, with the chat box, the send path and /btw as things to watch. */
function setup() {
  const box: string[] = [];
  const send = vi.fn();
  const askAside = vi.fn((_text: string) => true);
  const asideRefused = vi.fn();
  const armSend = vi.fn();
  const heard = { next: "" };
  const transcribe = vi.fn(async (_pcm: Uint8Array, _lang: string, _prompt?: string) => heard.next);
  const stopMic = vi.fn();
  const open: OpenCapture = () => Promise.resolve({ stop: stopMic });
  let dictation!: Dictation;
  const router = new VoiceRouter({
    write: (text) => box.push(text),
    send,
    askAside,
    asideRefused,
    armSend,
    spokenSend,
    command: (command) => {
      if (command === "stop") {
        router.stop();
        dictation.setCommandsOnly(true);
      } else if (command === "start") {
        router.stopped = false;
        dictation.setCommandsOnly(false);
      } else if (command === "chat") router.setChat(true);
      else if (command === "work") router.setChat(false);
      else if (command === "approve") return false;
      return true;
    },
  });
  dictation = new Dictation(
    { onText: (text) => router.heard(text), onState: vi.fn(), onError: vi.fn(), commandWords: () => true },
    () => "en",
    open,
    transcribe,
  );
  /** The owner says `text`, taking `ms` of voice, and pauses. */
  const say = async (text: string, ms = 1000) => {
    heard.next = text;
    dictation.samples(voice(ms));
    dictation.samples(quiet(900));
    await flush();
  };
  return { router, dictation, box, send, askAside, asideRefused, armSend, transcribe, stopMic, say };
}

describe("the three microphone states", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    t.dictation.start();
    await flush();
    t.dictation.samples(quiet(500));
  });

  it("normal: what is said is written, and goes on to be sent", async () => {
    await t.say("fix the parser");
    expect(t.box).toEqual(["fix the parser"]);
    expect(t.armSend).toHaveBeenCalledTimes(1);
  });

  it("stopped: an utterance leaves the chat box and the send path untouched, and nothing is kept", async () => {
    await t.say("Stop.", 400);
    expect(t.router.stopped).toBe(true);
    t.transcribe.mockClear();

    await t.say("delete the whole database", 1000);
    await t.say("send", 400);

    expect(t.box).toEqual([]);
    expect(t.send).not.toHaveBeenCalled();
    expect(t.askAside).not.toHaveBeenCalled();
    expect(t.armSend).not.toHaveBeenCalled();
    // Nothing stays behind to come out later.
    t.router.sendNow();
    expect(t.send).not.toHaveBeenCalled();
    expect(JSON.stringify(t.router)).not.toContain("delete");
  });

  it("stopped: \"start\" then a sentence writes it, and not what was said while stopped", async () => {
    // SPEC CHANGED (the owner, 2026-11-11): a lone word with no sentence near it is noise in
    // hands-free (`dictation.ts`), so this said "hello" alone and expected it written.
    await t.say("Stop.", 400);
    await t.say("this is private", 1000);
    await t.say("Start.", 400);
    expect(t.router.stopped).toBe(false);
    await t.say("hello, now fix the parser", 1200);
    expect(t.box).toEqual(["hello, now fix the parser"]);
    expect(t.armSend).toHaveBeenCalledTimes(1);
  });

  it("stopped: the mic stays open, and a long phrase never reaches the speech model at all", async () => {
    await t.say("Stop.", 400);
    t.transcribe.mockClear();
    await t.say("a long private sentence said to someone in the room", 4000);
    expect(t.stopMic).not.toHaveBeenCalled();
    expect(t.dictation.listening).toBe(true);
    expect(t.transcribe).not.toHaveBeenCalled();
    await t.say("Start.", 400);
    expect(t.transcribe).toHaveBeenCalledTimes(1);
    expect(t.router.stopped).toBe(false);
  });

  it("off: the mic really closes, and hears nothing at all", async () => {
    t.dictation.stop();
    expect(t.stopMic).toHaveBeenCalledTimes(1);
    t.transcribe.mockClear();
    await t.say("Start.", 400);
    expect(t.transcribe).not.toHaveBeenCalled();
    expect(t.router.stopped).toBe(false);
  });
});

describe("whole-utterance commands", () => {
  it("sends \"stop the server\" to the agent as ordinary speech", async () => {
    const t = setup();
    t.dictation.start();
    await flush();
    t.dictation.samples(quiet(500));
    await t.say("stop the server");
    expect(t.router.stopped).toBe(false);
    expect(t.box).toEqual(["stop the server"]);
  });

  it("keeps a lone command however little voice it holds", async () => {
    const t = setup();
    t.dictation.start();
    await flush();
    t.dictation.samples(quiet(500));
    await t.say("Stop.", 150);
    expect(t.router.stopped).toBe(true);
    expect(t.box).toEqual([]);
  });

  it("lets a command that doesn't apply now be ordinary speech", async () => {
    const t = setup();
    t.dictation.start();
    await flush();
    t.dictation.samples(quiet(500));
    await t.say("Approve.");
    expect(t.box).toEqual(["Approve."]);
  });
});

describe("chat mode's way to /btw", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => {
    t = setup();
    t.dictation.start();
    await flush();
    t.dictation.samples(quiet(500));
    await t.say("Chat mode.", 400);
  });

  it("asks the side thread, and never touches the chat box or the main agent's send", async () => {
    await t.say("what is the weather");
    await t.say("in Delhi today");
    expect(t.box).toEqual([]);
    t.router.sendNow();
    expect(t.askAside).toHaveBeenCalledTimes(1);
    expect(t.askAside).toHaveBeenCalledWith("what is the weather in Delhi today");
    expect(t.send).not.toHaveBeenCalled();
  });

  it("asks at once on a spoken send", async () => {
    await t.say("what is the weather send");
    expect(t.askAside).toHaveBeenCalledWith("what is the weather");
    expect(t.send).not.toHaveBeenCalled();
  });

  it("goes back to the chat box on work mode", async () => {
    await t.say("Back to work.", 400);
    await t.say("fix the parser");
    expect(t.box).toEqual(["fix the parser"]);
    expect(t.askAside).not.toHaveBeenCalled();
  });

  it("treats \"chat mode\" inside a longer sentence as ordinary speech", async () => {
    await t.say("Back to work.", 400);
    await t.say("the chat mode button is broken");
    expect(t.router.chat).toBe(false);
    expect(t.box).toEqual(["the chat mode button is broken"]);
  });

  it("says so when the side thread can't take it", async () => {
    t.askAside.mockImplementation(() => false);
    await t.say("what is the weather send");
    expect(t.asideRefused).toHaveBeenCalledTimes(1);
    expect(t.box).toEqual([]);
  });

  it("while stopped, throws chat mode's words away too", async () => {
    await t.say("Stop.", 400);
    await t.say("private words");
    t.router.sendNow();
    expect(t.askAside).not.toHaveBeenCalled();
  });
});

describe("inline 'by the way' / 'btw' one-shot routing", () => {
  it("routes 'by the way ...' straight to /btw aside without touching the main chat box, then returns to normal work", async () => {
    const t = setup();
    t.dictation.start();
    await flush();
    t.dictation.samples(quiet(500));

    await t.say("by the way tell me what port it uses");
    expect(t.box).toEqual([]);
    expect(t.router.chat).toBe(false);
    expect(t.router.pendingAside).toBe(true);
    t.router.sendNow();
    expect(t.askAside).toHaveBeenCalledTimes(1);
    expect(t.askAside).toHaveBeenCalledWith("tell me what port it uses");
    expect(t.send).not.toHaveBeenCalled();
    expect(t.router.pendingAside).toBe(false);

    // Next normal utterance returns straight to the main agent box automatically.
    await t.say("now fix the build error");
    expect(t.box).toEqual(["now fix the build error"]);
  });

  it("switches into persistent /btw mode on standalone 'by the way' or 'btw'", async () => {
    const t = setup();
    t.dictation.start();
    await flush();
    t.dictation.samples(quiet(500));

    await t.say("By the way.", 400);
    expect(t.router.chat).toBe(true);
    await t.say("buy the way tell me the weather send");
    expect(t.askAside).toHaveBeenCalledWith("tell me the weather");
    expect(t.box).toEqual([]);
  });

  it("falls back to normal chat box when surface has no /btw aside handler", () => {
    const box: string[] = [];
    const askAside = vi.fn(() => false);
    const router = new VoiceRouter({
      write: (text) => box.push(text),
      send: vi.fn(),
      askAside,
      canAskAside: () => false,
      asideRefused: vi.fn(),
      armSend: vi.fn(),
      spokenSend,
      command: () => false,
    });
    router.heard("by the way tell me the bitcoin price");
    expect(box).toEqual(["by the way tell me the bitcoin price"]);
    expect(askAside).not.toHaveBeenCalled();
  });
});
