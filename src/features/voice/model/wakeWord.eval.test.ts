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
    expect(wakeWordPromptHint(id)).toContain("Hey Uma");
    expect(wakeWordPromptHint(id)).toContain("ooma");
  });

  it("activates in standby ONLY on prefixed wake phrases and supports pronunciation variants", () => {
    const cases: Array<[string, string]> = [
      ["Hey Uma", ""],
      ["hi ooma", ""],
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

  it("strictly rejects bare name and lookalike false-positives in standby mode", () => {
    for (const phrase of [
      "Uma",
      "ooma",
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
});
