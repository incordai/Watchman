// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Every decision to say something, or not to, leaves a line in watchman.log
 * naming who asked and what decided it (speechLog.ts): a reply heard when
 * the owner thought read-aloud was off is then read in the log (2026-10-31:
 * the switch checked was the iPad's, whose settings are its own).
 */

const logged = vi.fn((_event: string, _detail?: string) => undefined);
vi.mock("../../../shared/appLog", () => ({ appLog: (event: string, detail?: string) => logged(event, detail) }));
const spoken = vi.fn(async (_text: string) => undefined);
vi.mock("./speech", () => ({
  speak: (text: string) => spoken(text),
  isSpeaking: () => false,
  playPrepared: async () => undefined,
  speechInterrupts: () => 0,
}));
vi.mock("../../../integrations/harness/core/registry", () => ({ runHarnessTextPrompt: async () => "All done." }));
vi.mock("../../../integrations/harness/core/textHarness", () => ({ pickTextHarness: (h: string) => h }));

const { readReplyAloud, readApprovalAloud } = await import("./readAloud");
const { setVoiceModeOpen } = await import("./notificationSpeech");
const { saveReadAloud, saveNotifySpeak } = await import("./voicePreferences");

const lines = (event: string) => logged.mock.calls.filter(([name]) => name === event).map(([, detail]) => detail ?? "");

beforeEach(() => {
  localStorage.clear();
  logged.mockClear();
  spoken.mockClear();
});
afterEach(() => {
  setVoiceModeOpen(false);
  localStorage.clear();
});

describe("the speech log", () => {
  it("says why a finished reply was not spoken: voice mode closed and read-aloud off", async () => {
    await readReplyAloud({ from: "session-on-screen", sessionId: "s1", reply: "Fixed it.", harness: "claude", cwd: "/p" });
    expect(spoken).not.toHaveBeenCalled();
    const [line] = lines("speech.reply");
    expect(line).toContain("from=session-on-screen");
    expect(line).toContain("session=s1");
    expect(line).toContain("voiceMode=false");
    expect(line).toContain("allowedBy=none");
    expect(line).toContain("readAloud=false");
    expect(line).toMatch(/window=\S+/);
  });

  it("names the read-aloud switch when it is what let a reply be said, before the summary and again before speaking", async () => {
    saveReadAloud(true);
    await readReplyAloud({ from: "chat", reply: "Fixed it.", harness: "claude", cwd: "/p" });
    expect(spoken).toHaveBeenCalledTimes(1);
    const reply = lines("speech.reply");
    expect(reply).toHaveLength(2);
    expect(reply[0]).toContain("step=finished");
    expect(reply[1]).toContain("step=speak");
    for (const line of reply) expect(line).toContain("allowedBy=read-aloud");
  });

  it("names voice mode when it is what let a reply be said, and logs voice mode opening and ending", async () => {
    setVoiceModeOpen(true, "s1");
    await readReplyAloud({ from: "voice-mode-session", sessionId: "s1", reply: "Fixed it.", harness: "claude", cwd: "/p" });
    setVoiceModeOpen(false);
    expect(lines("speech.reply").every((line) => line.includes("allowedBy=voice-mode"))).toBe(true);
    expect(lines("speech.voice-mode")).toEqual([expect.stringContaining("open=true session=s1"), expect.stringContaining("open=false")]);
  });

  it("says why a notification was or wasn't spoken", async () => {
    saveNotifySpeak(false);
    await readApprovalAloud("claude", { title: "Run `npm test`" });
    saveNotifySpeak(true);
    await readApprovalAloud("claude", { title: "Run `npm test`" });
    const [refused, said] = lines("speech.notification");
    expect(refused).toContain("what=approval");
    expect(refused).toContain("refusedBy=notify-off");
    expect(said).toContain("allowedBy=notify");
    expect(spoken).toHaveBeenCalledTimes(1);
  });
});
