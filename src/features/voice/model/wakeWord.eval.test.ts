// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_ASSISTANT_NAME,
  DEFAULT_WAKE_PRONUNCIATIONS,
  WakeWordListener,
  loadWakeIdentity,
  matchWakeWord,
  parsePronunciationInput,
  saveWakeIdentity,
  standbyWakeKeepWords,
  wakeWordKeepWords,
  wakeWordPromptHint,
} from "./wakeWord";
import { VoiceRouter } from "./voiceRouter";

describe("wakeWord identity & pronunciation matching (eval)", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("defaults to Uma with 3 pronunciation spellings (uma, ooma, oooma)", () => {
    const id = loadWakeIdentity();
    expect(id.name).toBe(DEFAULT_ASSISTANT_NAME);
    expect(id.pronunciations).toEqual([...DEFAULT_WAKE_PRONUNCIATIONS]);
    const hint = wakeWordPromptHint(id);
    expect(hint).toContain("Hey Uma");
    expect(hint).toContain("ooma");
    // Prompt hint & compact keep words stay pure and undiluted by spatial menu/gesture commands.
    expect(hint).not.toMatch(/open items|gesture|minimize/i);
    expect(wakeWordKeepWords(id)).not.toContain("gesture off");
    expect(standbyWakeKeepWords(id).slice(0, 5)).toContain("uma");
  });

  it("activates in standby on BOTH prefixed wake phrases ('Hey Uma') AND bare 'Uma' + multi-accent variants", () => {
    const cases: Array<[string, string]> = [
      ["Hey Uma", ""],
      ["Uma", ""],
      ["ooma", ""],
      ["Uma, check my weather", "check my weather"],
      ["hi ooma", ""],
      ["Hay Uma", ""],
      ["Hai Uma, open Chrome", "open Chrome"],
      ["Hey Omar.", ""],
      ["Hey Oman.", ""],
      ["Hey Uban.", ""],
      ["Hey Uman.", ""],
      ["Hey Umar.", ""],
      ["Hey Emma.", ""],
      ["Hey Amma.", ""],
      ["Hey Huma.", ""],
      ["Hey Youma.", ""],
      ["Heyuma", ""],
      ["Okuma check coding status", "check coding status"],
      ["Alo Uma", ""],
      ["Oye Uma", ""],
      ["OK oooma", ""],
      ["Okay Uma, check coding status", "check coding status"],
      ["Hey Ooma tell the watchman coder to add dark mode", "tell the watchman coder to add dark mode"],
      ["Hi Uma wake up", ""],
    ];
    for (const [spoken, expectedRemainder] of cases) {
      const m = matchWakeWord(spoken, {
        name: "Uma",
        pronunciations: ["uma", "ooma", "oooma"],
        mode: "standby",
      });
      expect(m, `expected standby match for "${spoken}"`).not.toBeNull();
      expect(m?.remainder).toBe(expectedRemainder);
    }
  });

  it("strictly rejects lookalike false-positives in standby mode", () => {
    for (const phrase of [
      "um",
      "um a second",
      "Hey human how are you",
      "Hey woman wait a second",
      "Hey um a quick question",
      "You may want to check that",
      "Summer plans for next week",
      "OK humor me for a second",
      "Hi mama I am home",
    ]) {
      const m = matchWakeWord(phrase, {
        name: "Uma",
        pronunciations: ["uma", "ooma", "oooma"],
        mode: "standby",
      });
      expect(m, `must NOT falsely wake on "${phrase}"`).toBeNull();
    }
  });

  it("wakes from sleep/stopped mode on bare Uma or pronunciation variants and passes follow-up command", () => {
    expect(
      matchWakeWord("Uma", { name: "Uma", pronunciations: ["uma", "ooma", "oooma"], mode: "sleep" }),
    ).toMatchObject({ matched: true, remainder: "" });

    expect(
      matchWakeWord("ooma", { name: "Uma", pronunciations: ["uma", "ooma", "oooma"], mode: "sleep" }),
    ).toMatchObject({ matched: true, remainder: "" });

    expect(
      matchWakeWord("oooma, wake up", { name: "Uma", pronunciations: ["uma", "ooma", "oooma"], mode: "sleep" }),
    ).toMatchObject({ matched: true, remainder: "" });

    expect(
      matchWakeWord("Uma check the coding work", {
        name: "Uma",
        pronunciations: ["uma", "ooma", "oooma"],
        mode: "sleep",
      }),
    ).toMatchObject({ matched: true, remainder: "check the coding work" });

    // Still rejects false positives in sleep mode
    expect(
      matchWakeWord("um a second please", {
        name: "Uma",
        pronunciations: ["uma", "ooma", "oooma"],
        mode: "sleep",
      }),
    ).toBeNull();
    expect(
      matchWakeWord("human error", {
        name: "Uma",
        pronunciations: ["uma", "ooma", "oooma"],
        mode: "sleep",
      }),
    ).toBeNull();
  });

  it("adapts automatically when the owner renames the assistant + adds 3 custom pronunciations on DNA page", () => {
    const parsed = parsePronunciationInput("Aarav, arav, aruv, arav");
    expect(parsed).toEqual(["aarav", "arav", "aruv"]);

    const saved = saveWakeIdentity("Aarav", parsed);
    expect(saved.name).toBe("Aarav");
    expect(saved.pronunciations).toEqual(["aarav", "arav", "aruv"]);

    const loaded = loadWakeIdentity();
    expect(loaded).toEqual(saved);

    expect(
      matchWakeWord("Hey aruv, what is running?", {
        name: loaded.name,
        pronunciations: loaded.pronunciations,
        mode: "standby",
      }),
    ).toMatchObject({ matched: true, remainder: "what is running?" });

    expect(
      matchWakeWord("arav", {
        name: loaded.name,
        pronunciations: loaded.pronunciations,
        mode: "sleep",
      }),
    ).toMatchObject({ matched: true, remainder: "" });
  });

  it("VoiceRouter wakes sleeping or stopped mode on bare Uma/ooma and forwards immediate command", () => {
    let sleeping = true;
    const commands: string[] = [];
    const written: string[] = [];
    const armed = vi.fn();

    const router = new VoiceRouter({
      write: (t) => written.push(t),
      send: vi.fn(),
      askAside: () => false,
      command: (cmd) => {
        commands.push(cmd);
        if (cmd === "wake") sleeping = false;
        if (cmd === "start") router.stopped = false;
        return true;
      },
      asideRefused: vi.fn(),
      armSend: armed,
      spokenSend: (text) => ({ text, send: false }),
      isSleeping: () => sleeping,
    });

    router.stop();
    router.heard("ooma check coding status");

    expect(commands).toEqual(["start", "wake"]);
    expect(router.stopped).toBe(false);
    expect(sleeping).toBe(false);
    expect(written).toEqual(["check coding status"]);
    expect(armed).toHaveBeenCalledTimes(1);
  });

  it("WakeWordListener runs locally, fires onWake with remainder, and stops standby mic on wake", async () => {
    let pushAudio: ((samples: Float32Array) => void) | null = null;
    const stopCapture = vi.fn();
    const onWake = vi.fn();
    const transcribe = vi.fn(async () => "Hey Ooma, check coding work");

    const listener = new WakeWordListener({
      onWake,
      transcribe,
      openCapture: async (cb) => {
        pushAudio = cb;
        return { stop: stopCapture };
      },
    });

    expect(await listener.start()).toBe(true);
    expect(listener.isRunning()).toBe(true);

    // Feed 400ms of periodic 200Hz voiced tone (> threshold & voiced) followed by 750ms of silence.
    const speech = new Float32Array(6400);
    for (let i = 0; i < speech.length; i += 1) {
      speech[i] = 0.25 * Math.sin((2 * Math.PI * 200 * i) / 16000);
    }
    const silence = new Float32Array(12000).fill(0);
    pushAudio!(speech);
    pushAudio!(silence);

    await vi.waitFor(() => {
      expect(onWake).toHaveBeenCalledTimes(1);
    });
    expect(onWake).toHaveBeenCalledWith(
      expect.objectContaining({
        matched: true,
        mode: "standby",
        remainder: "check coding work",
      }),
    );
    expect(stopCapture).toHaveBeenCalledTimes(1);
    expect(listener.isRunning()).toBe(false);
  });

  it("WakeWordListener wakes on calm normal-volume 'Uma' (0.005 RMS, no shouting) and sends keepWords to STT", async () => {
    let pushAudio: ((samples: Float32Array) => void) | null = null;
    const stopCapture = vi.fn();
    const onWake = vi.fn();
    const transcribe = vi.fn(async () => "Uma");

    const listener = new WakeWordListener({
      onWake,
      transcribe,
      openCapture: async (cb) => {
        pushAudio = cb;
        return { stop: stopCapture };
      },
    });

    expect(await listener.start()).toBe(true);

    // Feed 200ms of calm desk-distance 200Hz voice (peak 0.007 => ~0.005 RMS, well below the old 0.008 floor!)
    const calmVoice = new Float32Array(3200);
    for (let i = 0; i < calmVoice.length; i += 1) {
      calmVoice[i] = 0.007 * Math.sin((2 * Math.PI * 200 * i) / 16000);
    }
    const silence = new Float32Array(9600).fill(0);
    pushAudio!(calmVoice);
    pushAudio!(silence);

    await vi.waitFor(() => {
      expect(onWake).toHaveBeenCalledTimes(1);
    });
    expect(onWake).toHaveBeenCalledWith(
      expect.objectContaining({
        matched: true,
        mode: "standby",
        matchedPhrase: "uma",
        remainder: "",
      }),
    );
    // Proves keepWords were forwarded to local Inmem STT so calm "Hey Uma" / "Uma" is never dropped as noise.
    expect(transcribe).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      "",
      expect.stringContaining("Hey Uma"),
      "",
      expect.arrayContaining(["uma", "hey uma", "ooma", "hey omar", "hey umar", "hey emma", "hey amma", "hey youma"]),
    );
  });

  it("WakeWordListener uses local Rustpotter first with ZERO STT calls on hits and misses when trained", async () => {
    let pushAudio: ((samples: Float32Array) => void) | null = null;
    const stopCapture = vi.fn();
    const onWake = vi.fn();
    const transcribe = vi.fn(async () => "should never be called");
    let detectNext = false;
    const checkRustpotter = vi.fn(async () => ({
      detected: detectNext,
      slug: detectNext ? "hey-uma" : null,
      name: detectNext ? "Hey Uma" : null,
      phrase: detectNext ? "Hey Uma" : null,
      category: detectNext ? ("wake" as const) : null,
      score: detectNext ? 0.72 : 0,
      avg_score: detectNext ? 0.48 : 0,
      matched_at_ms: detectNext ? 350 : 0,
      clip_ms: 400,
      loaded_models: 1,
    }));

    const listener = new WakeWordListener({
      onWake,
      transcribe,
      checkRustpotter,
      openCapture: async (cb) => {
        pushAudio = cb;
        return { stop: stopCapture };
      },
    });
    expect(await listener.start()).toBe(true);

    const speech = new Float32Array(6400);
    for (let i = 0; i < speech.length; i += 1) {
      speech[i] = 0.25 * Math.sin((2 * Math.PI * 200 * i) / 16000);
    }
    const silence = new Float32Array(12000).fill(0);

    // 1. Background speech (Rustpotter miss): 0 STT calls, stays listening.
    detectNext = false;
    pushAudio!(speech);
    pushAudio!(silence);
    await vi.waitFor(() => {
      expect(checkRustpotter).toHaveBeenCalledTimes(1);
    });
    // Allow handlePhrase's finally block to clear inFlight before the next utterance.
    await new Promise((r) => setTimeout(r, 15));
    expect(transcribe).not.toHaveBeenCalled();
    expect(onWake).not.toHaveBeenCalled();
    expect(listener.isRunning()).toBe(true);

    // 2. Owner says "Hey Uma" (Rustpotter hit): wakes instantly with 0 STT calls.
    detectNext = true;
    pushAudio!(speech);
    pushAudio!(silence);
    await vi.waitFor(() => {
      expect(onWake).toHaveBeenCalledTimes(1);
    });
    expect(transcribe).not.toHaveBeenCalled();
    expect(onWake).toHaveBeenCalledWith(
      expect.objectContaining({
        matched: true,
        mode: "standby",
        matchedPhrase: "Hey Uma",
        remainder: "",
      }),
    );
    expect(stopCapture).toHaveBeenCalledTimes(1);
  });
});
