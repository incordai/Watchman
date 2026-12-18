// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Per-page character audio queueing, background pre-recording, and hands-free
 * auto-follow between Chat <-> Station (and silence on any other page):
 *
 *   1. Switching Chat -> Station stops Chat's audio immediately, keeps the
 *      interrupted/pending audio in Chat's queue (pre-recorded in the background),
 *      and automatically moves hands-free to Station.
 *   2. Replies arriving on the hidden page (Chat while on Station, or Station
 *      while on Chat) pre-record silently in that page's queue and play
 *      immediately from the pre-recorded AudioBuffer when the owner returns.
 *   3. Sending a message or tapping Stop on Station does NOT wipe Chat's queued
 *      audio (and vice versa).
 *   4. Switching to any other page (Settings, Design, Inbox, etc.) immediately
 *      stops speaking, pauses hands-free listening, hides the character, and
 *      restores cleanly when returning to Chat or Station.
 */

const dictationEvents = vi.hoisted(
  () => [] as Array<{ scope: string; action: "start" | "stop" | "abort" | "commandsOnly"; on?: boolean }>,
);
const dictationInstances = vi.hoisted(
  () => [] as Array<{ scope: () => string; emitText: (text: string) => void }>,
);
const speechCalls = vi.hoisted(() => ({
  spoken: [] as Array<{ text: string; onSuspend?: (remaining: string) => void }>,
  prepared: [] as Array<{ text: string; lane?: string; buffer: AudioBuffer }>,
  playedPrepared: [] as Array<{ buffer: AudioBuffer; text?: string }>,
  suspendCount: 0,
  interrupts: 0,
  activeSuspend: null as (() => void) | null,
  activeEnd: null as (() => void) | null,
  holdLiveSpeak: false,
}));

vi.mock("../model/voiceEngine", async (importOriginal) => {
  const real = await importOriginal<typeof import("../model/voiceEngine")>();
  return {
    ...real,
    fetchVoiceStatus: async () => real.parseVoiceStatus({ available: true, loaded: true, served_by: "local" }),
  };
});
vi.mock("../../../platform/tauri/serving", () => ({
  unlessServing: (start: () => (() => void) | void) => start() ?? (() => undefined),
}));
vi.mock("../model/dictation", () => ({
  Dictation: class {
    private readonly cwdFn: () => string;
    private readonly onTextFn: (text: string) => void;
    listening = false;
    constructor(events: { onText: (text: string) => void }, _l?: unknown, _s?: unknown, _o?: unknown, cwdFn?: () => string) {
      this.onTextFn = events.onText;
      this.cwdFn = cwdFn ?? (() => "");
      dictationInstances.push({
        scope: () => this.cwdFn() || "chat",
        emitText: (t) => this.onTextFn(t),
      });
    }
    start() {
      this.listening = true;
      dictationEvents.push({ scope: this.cwdFn() || "chat", action: "start" });
    }
    stop() {
      this.listening = false;
      dictationEvents.push({ scope: this.cwdFn() || "chat", action: "stop" });
    }
    abort() {
      this.listening = false;
      dictationEvents.push({ scope: this.cwdFn() || "chat", action: "abort" });
    }
    setCommandsOnly(on: boolean) {
      dictationEvents.push({ scope: this.cwdFn() || "chat", action: "commandsOnly", on });
    }
  },
  spokenSend: (text: string) => ({ text, send: false }),
}));
vi.mock("../model/speech", async (importOriginal) => {
  const real = await importOriginal<typeof import("../model/speech")>();
  return {
    ...real,
    speak: (text: string, options?: { onSuspend?: (remaining: string) => void }) => {
      speechCalls.spoken.push({ text, onSuspend: options?.onSuspend });
      if (!speechCalls.holdLiveSpeak) return Promise.resolve();
      return new Promise<void>((resolve) => {
        speechCalls.activeEnd = () => {
          speechCalls.activeEnd = null;
          speechCalls.activeSuspend = null;
          resolve();
        };
        speechCalls.activeSuspend = () => {
          const end = speechCalls.activeEnd;
          speechCalls.activeEnd = null;
          speechCalls.activeSuspend = null;
          options?.onSuspend?.(text);
          end?.();
        };
      });
    },
    prepareSpeech: async (text: string, _voice: string, lane?: string) => {
      const buffer = { duration: 1, __text: text } as unknown as AudioBuffer;
      speechCalls.prepared.push({ text, lane, buffer });
      return buffer;
    },
    playPrepared: async (
      buffer: AudioBuffer,
      _what?: string,
      options?: { text?: string; onSuspend?: () => void; onStart?: () => void },
    ) => {
      options?.onStart?.();
      speechCalls.playedPrepared.push({ buffer, text: options?.text });
    },
    stopSpeaking: () => {
      speechCalls.interrupts += 1;
      speechCalls.activeSuspend = null;
      speechCalls.activeEnd?.();
    },
    suspendSpeaking: () => {
      speechCalls.suspendCount += 1;
      const suspend = speechCalls.activeSuspend;
      speechCalls.activeSuspend = null;
      suspend?.();
    },
    speechInterrupts: () => speechCalls.interrupts,
    unlockSpeech: () => undefined,
  };
});
vi.mock("@tauri-apps/api/event", () => ({
  emit: () => Promise.resolve(),
  listen: () => Promise.resolve(() => undefined),
}));
vi.mock("../../../platform/web/mode", () => ({ isWebClient: () => false }));

const { VoiceButton, resetHandsFreeFollowForTests } = await import("./VoiceButton");
const { resetVoiceStatusForTests } = await import("./useVoiceStatus");
const { isVoiceModeOpen, setVoiceModeOpen, voiceModeSessionId } = await import("../model/notificationSpeech");
const { speechQueue, SPEECH_RANK } = await import("../model/speechQueue");
const {
  CHAT_VOICE_SCOPE,
  OTHER_VOICE_SCOPE,
  resetVoiceSurfaceForTests,
  sessionVoiceScope,
  setActiveVoiceSurface,
} = await import("../model/voiceSurface");
const {
  beginChatSpeech,
  beginTurnSpeech,
  finishChatSpeech,
  finishTurnSpeech,
  observeChatText,
  observeTurnEvent,
  resetTurnSpeechForTests,
} = await import("../model/turnSpeech");
const { stopSpeaking } = await import("../model/speech");

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("AudioContext", class {});
  dictationEvents.length = 0;
  speechCalls.spoken.length = 0;
  speechCalls.prepared.length = 0;
  speechCalls.playedPrepared.length = 0;
  speechCalls.suspendCount = 0;
  speechCalls.interrupts = 0;
  speechCalls.activeSuspend = null;
  speechCalls.activeEnd = null;
  speechCalls.holdLiveSpeak = false;
  resetVoiceStatusForTests();
  resetHandsFreeFollowForTests();
  resetTurnSpeechForTests();
  resetVoiceSurfaceForTests();
  speechQueue.resetForTests();
  setVoiceModeOpen(false);
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetHandsFreeFollowForTests();
  resetTurnSpeechForTests();
  resetVoiceSurfaceForTests();
  speechQueue.resetForTests();
  setVoiceModeOpen(false);
  resetVoiceStatusForTests();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const settle = async (times = 4) => {
  for (let i = 0; i < times; i++) {
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
  }
};

async function mountChatAndStation(visiblePage: "chat" | "station" | "other", sessionId = "s1") {
  await act(async () =>
    root.render(
      createElement(
        Fragment,
        null,
        createElement(
          "div",
          { "data-page": "chat", className: visiblePage === "chat" ? "flex" : "hidden" },
          createElement(VoiceButton, {
            onText: () => undefined,
            voiceScope: CHAT_VOICE_SCOPE,
            cwd: "chat",
          }),
        ),
        createElement(
          "div",
          { "data-page": "station", className: visiblePage === "station" ? "flex" : "hidden" },
          createElement(VoiceButton, {
            onText: () => undefined,
            sessionId,
            voiceScope: sessionVoiceScope(sessionId),
            cwd: `station:${sessionId}`,
          }),
        ),
      ),
    ),
  );
  await act(async () => {
    setActiveVoiceSurface(
      visiblePage === "chat"
        ? CHAT_VOICE_SCOPE
        : visiblePage === "station"
          ? sessionVoiceScope(sessionId)
          : OTHER_VOICE_SCOPE,
    );
  });
  await settle();
}

const wavesFor = (page: "chat" | "station") =>
  container.querySelectorAll<HTMLButtonElement>(`[data-page="${page}"] button[aria-pressed]`)[1]!;

describe("hands-free auto-follow between Chat and Station, and quiet on other pages", () => {
  it("moves hands-free from Chat to Station and back to Chat automatically", async () => {
    await mountChatAndStation("chat", "s1");
    await act(async () => wavesFor("chat").click());
    await settle();
    expect(isVoiceModeOpen()).toBe(true);
    expect(voiceModeSessionId()).toBeNull();
    expect(wavesFor("chat").getAttribute("aria-pressed")).toBe("true");
    expect(wavesFor("station").getAttribute("aria-pressed")).toBe("false");

    // Switch from Chat -> Station: hands-free follows to Station session s1.
    dictationEvents.length = 0;
    await mountChatAndStation("station", "s1");
    expect(isVoiceModeOpen()).toBe(true);
    expect(voiceModeSessionId()).toBe("s1");
    expect(wavesFor("station").getAttribute("aria-pressed")).toBe("true");
    expect(wavesFor("chat").getAttribute("aria-pressed")).toBe("false");
    expect(dictationEvents.some((e) => e.scope === "chat" && e.action === "stop")).toBe(true);
    expect(dictationEvents.some((e) => e.scope === "station:s1" && e.action === "start")).toBe(true);

    // Switch back from Station -> Chat: hands-free moves back to Chat.
    dictationEvents.length = 0;
    await mountChatAndStation("chat", "s1");
    expect(isVoiceModeOpen()).toBe(true);
    expect(voiceModeSessionId()).toBeNull();
    expect(wavesFor("chat").getAttribute("aria-pressed")).toBe("true");
    expect(wavesFor("station").getAttribute("aria-pressed")).toBe("false");
    expect(dictationEvents.some((e) => e.scope === "station:s1" && e.action === "stop")).toBe(true);
    expect(dictationEvents.some((e) => e.scope === "chat" && e.action === "start")).toBe(true);
  });

  it("stops speaking, hides the character, switches mic to silent action-only mode on other pages, and resumes full dictation on return", async () => {
    await mountChatAndStation("chat", "s1");
    await act(async () => wavesFor("chat").click());
    await settle();
    expect(document.querySelector('[role="region"][aria-label="Voice mode"]')).not.toBeNull();

    // Navigate to Settings / Memory ("other"): stops audio, hides figure, keeps mic in silent
    // action/command-only mode so operator commands ("go back to chat", "open settings") still work
    // while non-action speech is dropped and never written to Chat.
    dictationEvents.length = 0;
    const suspendsBefore = speechCalls.suspendCount;
    await mountChatAndStation("other", "s1");
    expect(speechCalls.suspendCount).toBeGreaterThan(suspendsBefore);
    expect(document.querySelector('[role="region"][aria-label="Voice mode"]')).toBeNull();
    expect(dictationEvents.some((e) => e.scope === "chat" && e.action === "commandsOnly" && e.on === true)).toBe(true);
    expect(dictationEvents.some((e) => e.scope === "chat" && e.action === "stop")).toBe(false);

    // Return to Station directly from Settings: hands-free activates on Station in full dictation mode.
    dictationEvents.length = 0;
    await mountChatAndStation("station", "s1");
    expect(isVoiceModeOpen()).toBe(true);
    expect(voiceModeSessionId()).toBe("s1");
    expect(document.querySelector('[role="region"][aria-label="Voice mode"]')).not.toBeNull();
    expect(dictationEvents.some((e) => e.scope === "station:s1" && e.action === "commandsOnly" && e.on === false)).toBe(true);
    expect(dictationEvents.some((e) => e.scope === "station:s1" && e.action === "start")).toBe(true);
  });
});

describe("per-page audio queueing with background pre-recording", () => {
  it("suspends Chat speech on switch to Station, keeps it pre-recorded in Chat's queue, and replays on return", async () => {
    await mountChatAndStation("chat", "s1");
    await act(async () => wavesFor("chat").click());
    await settle();

    speechCalls.holdLiveSpeak = true;
    const chatUtterance = speechQueue.say(SPEECH_RANK.main, "Here is your morning summary.", {
      scope: CHAT_VOICE_SCOPE,
    });
    await settle();
    expect(speechCalls.spoken.map((s) => s.text)).toEqual(["Here is your morning summary."]);

    // Switch to Station mid-speech: Chat audio stops and is preserved & pre-recorded in Chat's queue.
    await mountChatAndStation("station", "s1");
    await settle();
    expect(speechQueue.pendingCount(CHAT_VOICE_SCOPE)).toBe(1);
    expect(speechCalls.prepared.some((p) => p.text === "Here is your morning summary." && p.lane === "ahead")).toBe(true);

    // Sending a message on Station calls stopSpeaking() — must NOT wipe Chat's queued audio.
    stopSpeaking();
    await settle();
    expect(speechQueue.pendingCount(CHAT_VOICE_SCOPE)).toBe(1);

    // Switch back to Chat: plays immediately from the pre-recorded AudioBuffer!
    speechCalls.holdLiveSpeak = false;
    await mountChatAndStation("chat", "s1");
    await chatUtterance;
    await settle();
    expect(speechCalls.playedPrepared.map((p) => p.text)).toContain("Here is your morning summary.");
    expect(speechQueue.pendingCount(CHAT_VOICE_SCOPE)).toBe(0);
  });

  it("pre-records replies arriving on a hidden page (Chat while on Station, and Station while on Chat) and plays them on return", async () => {
    await mountChatAndStation("chat", "s1");
    await act(async () => wavesFor("chat").click());
    await settle();

    // Start a Chat turn, then immediately switch to Station before Chat answers.
    beginChatSpeech();
    await mountChatAndStation("station", "s1");

    // Chat's reply streams in while owner is on Station: silent on Station, pre-recorded in Chat queue!
    observeChatText("Your flights are confirmed for Monday.");
    finishChatSpeech();
    await settle();
    expect(speechCalls.spoken).toEqual([]);
    expect(speechCalls.playedPrepared).toEqual([]);
    expect(speechQueue.pendingCount(CHAT_VOICE_SCOPE)).toBe(1);
    expect(speechCalls.prepared.some((p) => p.text === "Your flights are confirmed for Monday." && p.lane === "ahead")).toBe(true);

    // Meanwhile start a Station turn on s1, then switch back to Chat before Station answers.
    beginTurnSpeech("s1");
    await mountChatAndStation("chat", "s1");
    await settle();

    // Chat's pre-recorded audio plays immediately upon returning to Chat!
    expect(speechCalls.playedPrepared.map((p) => p.text)).toContain("Your flights are confirmed for Monday.");
    expect(speechQueue.pendingCount(CHAT_VOICE_SCOPE)).toBe(0);

    // Station s1 answers while owner is in Chat: stays silent in Chat, pre-recorded in Station's queue!
    observeTurnEvent("s1", { type: "message.delta", text: "Build succeeded with zero errors. " });
    finishTurnSpeech("s1", "Build succeeded with zero errors.");
    await settle();
    expect(speechCalls.playedPrepared.map((p) => p.text)).not.toContain("Build succeeded with zero errors.");
    expect(speechQueue.pendingCount(sessionVoiceScope("s1"))).toBe(1);
    expect(speechCalls.prepared.some((p) => p.text === "Build succeeded with zero errors." && p.lane === "ahead")).toBe(true);

    // Switch to Settings ("other"): still silent, Station queue preserved.
    await mountChatAndStation("other", "s1");
    await settle();
    expect(speechQueue.pendingCount(sessionVoiceScope("s1"))).toBe(1);

    // Return to Station: Station's pre-recorded audio plays right away!
    await mountChatAndStation("station", "s1");
    await settle();
    expect(speechCalls.playedPrepared.map((p) => p.text)).toContain("Build succeeded with zero errors.");
    expect(speechQueue.pendingCount(sessionVoiceScope("s1"))).toBe(0);
  });
});
