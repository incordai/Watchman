// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";

const speak = vi.fn(async (_text: string, _options?: unknown) => undefined);
const voice = { speaking: false, interrupts: 0 };
vi.mock("./speech", () => ({
  speak: (text: string, options?: unknown) => speak(text, options),
  isSpeaking: () => voice.speaking,
  speechInterrupts: () => voice.interrupts,
}));
const summarize = vi.fn(async (_input: { prompt: string }) => "I fixed the bug. Shall I deploy it?");
vi.mock("../../../integrations/harness/core/registry", () => ({
  runHarnessTextPrompt: (input: { prompt: string }) => summarize(input),
}));
vi.mock("../../../integrations/harness/core/textHarness", () => ({ pickTextHarness: (h: string) => h }));
const prefs = {
  readAloud: false,
  speechVoice: "",
  language: "",
  voiceSource: "engine",
  engineVoice: "af_heart",
  notifySpeak: true,
  notifySource: "engine",
  notifyEngineVoice: "bm_george",
  notifySpeechVoice: "",
};
vi.mock("./voicePreferences", () => ({ loadVoicePreferences: () => prefs }));

import {
  readApprovalAloud,
  readReplyAloud,
  setReplyLeadIn,
  setVoiceModeOpen,
  subscribePreparing,
  subscribeSpokenReply,
} from "./readAloud";
import { readCardAloud, readNotificationAloud } from "./notificationSpeech";

const LONG_REPLY = Array.from({ length: 40 }, (_, i) => `Step ${i} of the change went through cleanly.`).join(" ");

/** Replies held mid-speech by a test: ended after it, so one failing test can't hold the next one's turn. */
const heldEnds: Array<() => void> = [];

afterEach(() => {
  setVoiceModeOpen(false);
  voice.speaking = false;
  prefs.notifySpeak = true;
  for (const end of heldEnds.splice(0)) end();
  speak.mockImplementation(async () => undefined);
  speak.mockClear();
  summarize.mockClear();
});

describe("spoken notifications", () => {
  it("says an approval's main line in the notifications' own voice", async () => {
    await readApprovalAloud("claude", { title: "Run `npm test`" });
    expect(speak).toHaveBeenCalledWith(
      "Claude Code is asking to: Run npm test.",
      expect.objectContaining({ source: "engine", engineVoice: "bm_george" }),
    );
  });

  // SPEC CHANGED, 2026-11-23 (the owner's Mac: an orchestration run in hands-free voice mode, and only cues were heard):
  // while hands-free is open, an approval and a card are said in voice mode's line, in the reply voice, whatever the
  // notification switch says. They used to keep quiet there, leaving only the ping.
  it("says an approval and a card in voice mode's line while hands-free is open, even with notifications off", async () => {
    setVoiceModeOpen(true);
    prefs.notifySpeak = false;
    await readApprovalAloud("claude", { title: "Run `npm test`" }, true);
    await readCardAloud({ token: "hands-free", title: "Merge mc/fix" });
    expect(speak.mock.calls.map(([text]) => text)).toEqual(["Claude Code is asking to: Run npm test.", "Merge mc/fix."]);
    // In the reply voice (voice mode's own line), not the notifications' voice.
    expect(speak).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ engineVoice: "af_heart" }));
  });

  it("never talks over something already being said", async () => {
    voice.speaking = true;
    await readCardAloud({ token: "busy", title: "Merge mc/fix" });
    expect(speak).not.toHaveBeenCalled();
  });

  it("stays quiet when spoken notifications are off, even with replies read aloud", async () => {
    prefs.notifySpeak = false;
    prefs.readAloud = true;
    await readCardAloud({ token: "off", title: "Merge mc/fix" });
    prefs.readAloud = false;
    expect(speak).not.toHaveBeenCalled();
  });

  it("says any kind's main line, or its kind's name when it has none, once per key", async () => {
    await readNotificationAloud("proxy", "", "proxy:1");
    await readNotificationAloud("proxy", "", "proxy:1");
    await readNotificationAloud("reminder", "Reminder: Fix the sidebar", "reminder:1");
    expect(speak.mock.calls.map((call) => call[0])).toEqual([
      "You have a proxy notification.",
      "Reminder: Fix the sidebar.",
    ]);
  });

  it("says a card without a title as a decision notification, once", async () => {
    await readCardAloud({ token: "untitled", title: "" });
    await readCardAloud({ token: "untitled", title: "" });
    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak.mock.calls[0]![0]).toBe("You have a decision notification.");
  });
});

describe("readReplyAloud", () => {
  it("stays quiet when reading aloud is off and the voice mode is closed", async () => {
    await readReplyAloud({ reply: "Done.", harness: "claude", cwd: "/tmp" });
    expect(speak).not.toHaveBeenCalled();
  });

  it("speaks a long reply's summary, not the reply, while the voice mode is open", async () => {
    setVoiceModeOpen(true);
    const seen: boolean[] = [];
    const off = subscribePreparing((now) => seen.push(now));
    await readReplyAloud({ reply: LONG_REPLY, harness: "claude", cwd: "/tmp" });
    off();
    expect(summarize).toHaveBeenCalledTimes(1);
    expect(speak).toHaveBeenCalledWith("I fixed the bug. Shall I deploy it?", expect.anything());
    // The voice mode is told while the summary is being made, and when it is done.
    expect(seen).toEqual([true, false]);
  });

  it("is told the summary is done even when making it fails", async () => {
    setVoiceModeOpen(true);
    summarize.mockRejectedValueOnce(new Error("no model"));
    const seen: boolean[] = [];
    const off = subscribePreparing((now) => seen.push(now));
    await readReplyAloud({ reply: LONG_REPLY, harness: "claude", cwd: "/tmp" });
    off();
    expect(seen).toEqual([true, false]);
    // The reply's own opening is spoken instead.
    expect(speak.mock.calls[0]![0]).toMatch(/^Step 0 of the change/);
  });
});

describe("replies finishing together (two sessions, the review 2026-10-31)", () => {
  /** speak() that ends only when told, recording what it said. */
  function held() {
    const ends: Array<() => void> = [];
    speak.mockImplementation(
      () =>
        new Promise<undefined>((resolve) => {
          const end = () => resolve(undefined);
          ends.push(end);
          heldEnds.push(end);
        }),
    );
    return ends;
  }
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("are said one after another: the second waits, it never cuts off the first", async () => {
    setVoiceModeOpen(true);
    const ends = held();
    const first = readReplyAloud({ reply: "The login bug is fixed.", harness: "claude", cwd: "/p", sessionId: "s1" });
    const second = readReplyAloud({ reply: "The docs are updated.", harness: "claude", cwd: "/p", sessionId: "s2" });
    await tick();
    expect(speak.mock.calls.map(([text]) => text)).toEqual(["The login bug is fixed."]);
    ends[0]!();
    await first;
    await tick();
    expect(speak.mock.calls.map(([text]) => text)).toEqual(["The login bug is fixed.", "The docs are updated."]);
    ends[1]!();
    await second;
    speak.mockImplementation(async () => undefined);
  });

  it("the owner stopping speech (a tap, starting to talk) drops the replies waiting their turn", async () => {
    setVoiceModeOpen(true);
    const ends = held();
    const first = readReplyAloud({ reply: "The login bug is fixed.", harness: "claude", cwd: "/p" });
    const second = readReplyAloud({ reply: "The docs are updated.", harness: "claude", cwd: "/p" });
    await tick();
    voice.interrupts += 1; // speech.ts stopSpeaking
    ends[0]!();
    await first;
    await second;
    expect(speak.mock.calls.map(([text]) => text)).toEqual(["The login bug is fixed."]);
    speak.mockImplementation(async () => undefined);
  });

  it("is asked again right before it is said: a session whose voice mode ended, or that was left, stays quiet", async () => {
    setVoiceModeOpen(true);
    let wanted = true;
    const ends = held();
    const first = readReplyAloud({ reply: "The login bug is fixed.", harness: "claude", cwd: "/p" });
    const second = readReplyAloud({
      reply: "The docs are updated.",
      harness: "claude",
      cwd: "/p",
      sessionId: "s2",
      stillWanted: () => wanted,
    });
    await tick();
    wanted = false;
    ends[0]!();
    await first;
    await second;
    expect(speak.mock.calls.map(([text]) => text)).toEqual(["The login bug is fixed."]);
    speak.mockImplementation(async () => undefined);
  });
});

describe("a reply's gesture sound (clipSounds.ts lead-in)", () => {
  it("comes first, with its clip told to the character, and the reply waits for it: never over it", async () => {
    setVoiceModeOpen(true);
    let end!: () => void;
    const done = new Promise<void>((resolve) => (end = resolve));
    setReplyLeadIn((words) => (words.includes("Done") ? { clip: "cheer_jump", done } : null));
    const heard: Array<[string, string | null]> = [];
    const off = subscribeSpokenReply((words, clip) => heard.push([words, clip]));
    const reply = readReplyAloud({ reply: "Done, all set.", harness: "claude", cwd: "/p" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(heard).toEqual([["Done, all set.", "cheer_jump"]]);
    expect(speak).not.toHaveBeenCalled();
    end();
    await reply;
    expect(speak).toHaveBeenCalledTimes(1);
    off();
    setReplyLeadIn(null);
  });

  it("is waited for no longer than a moment, so a sound that never ends can't hold a reply back", async () => {
    vi.useFakeTimers();
    setVoiceModeOpen(true);
    setReplyLeadIn(() => ({ clip: "bored", done: new Promise<void>(() => undefined) }));
    const reply = readReplyAloud({ reply: "Done.", harness: "claude", cwd: "/p" });
    await vi.advanceTimersByTimeAsync(2600);
    await reply;
    expect(speak).toHaveBeenCalledTimes(1);
    setReplyLeadIn(null);
    vi.useRealTimers();
  });

  it("never holds the reply more than 2.5 s: still waiting at 2.499 s, said at 2.5 s", async () => {
    vi.useFakeTimers();
    setVoiceModeOpen(true);
    setReplyLeadIn(() => ({ clip: "bored", done: new Promise<void>(() => undefined) }));
    const reply = readReplyAloud({ reply: "Done.", harness: "claude", cwd: "/p" });
    await vi.advanceTimersByTimeAsync(2499);
    expect(speak).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(speak).toHaveBeenCalledTimes(1);
    await reply;
    setReplyLeadIn(null);
    vi.useRealTimers();
  });

  it("says the reply right after a sound that ends early, with no wait of its own", async () => {
    vi.useFakeTimers();
    setVoiceModeOpen(true);
    let end!: () => void;
    setReplyLeadIn(() => ({ clip: "cheer_jump", done: new Promise<void>((resolve) => (end = resolve)) }));
    const reply = readReplyAloud({ reply: "Done.", harness: "claude", cwd: "/p" });
    await vi.advanceTimersByTimeAsync(400);
    expect(speak).not.toHaveBeenCalled();
    end();
    // No timer moves: the reply starts on the sound's end, not after the 2.5 s cap.
    await vi.advanceTimersByTimeAsync(0);
    expect(speak).toHaveBeenCalledTimes(1);
    await reply;
    setReplyLeadIn(null);
    vi.useRealTimers();
  });
});
