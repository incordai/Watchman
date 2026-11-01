import { afterEach, describe, expect, it, vi } from "vitest";

const speak = vi.fn(async (_text: string, _options?: unknown) => undefined);
const voice = { speaking: false };
vi.mock("./speech", () => ({
  speak: (text: string, options?: unknown) => speak(text, options),
  isSpeaking: () => voice.speaking,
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

afterEach(() => {
  setVoiceModeOpen(false);
  voice.speaking = false;
  prefs.notifySpeak = true;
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

  it("stays quiet, leaving only the ping, while hands-free is open", async () => {
    setVoiceModeOpen(true);
    await readApprovalAloud("claude", { title: "Run `npm test`" }, true);
    await readCardAloud({ token: "hands-free", title: "Merge mc/fix" });
    expect(speak).not.toHaveBeenCalled();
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
});
