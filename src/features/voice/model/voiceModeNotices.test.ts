// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * HANDS-FREE VOICE HEARS THE RUN (the owner's Mac, 2026-11-23: an orchestration run with hands-free voice on, and the owner
 * heard NOTHING). watchman.log showed every notice refused, `refusedBy=notify-off voiceMode=true`, and approvals
 * `outcome=speech_off`: only a sound cue played. While hands-free voice mode is open, the approve/deny cards and the run's
 * notices are SPOKEN whatever the notification and read-aloud switches say, in voice mode's own line; a card that needs the
 * owner is read with how to answer and can be answered by voice; a card the proxy handles gets one short line, never more.
 */

const speak = vi.fn(async (_text: string, _options?: unknown) => undefined);
vi.mock("./speech", () => ({
  speak: (text: string, options?: unknown) => speak(text, options),
  isSpeaking: () => false,
  speechInterrupts: () => 0,
}));
const prefs = {
  readAloud: false,
  speechVoice: "",
  language: "",
  voiceSource: "engine",
  engineVoice: "af_heart",
  notifySpeak: false,
  notifySource: "engine",
  notifyEngineVoice: "bm_george",
  notifySpeechVoice: "",
};
vi.mock("./voicePreferences", () => ({ loadVoicePreferences: () => prefs }));
const logged: string[] = [];
vi.mock("../../../shared/appLog", () => ({ appLog: (event: string, detail: string) => logged.push(`${event} ${detail}`) }));

import {
  PROXY_HANDLING_LINE,
  readCardAloud,
  readDecisionAloud,
  readNotificationAloud,
  resetNotificationSpeechForTests,
  sayProxyHandling,
  setVoiceModeOpen,
} from "./notificationSpeech";
import { answerApprovalByVoice, resetVoiceDecisionsForTests } from "./voiceDecisions";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const saidWords = () => speak.mock.calls.map(([text]) => text);

afterEach(() => {
  setVoiceModeOpen(false);
  resetVoiceDecisionsForTests();
  resetNotificationSpeechForTests();
  speak.mockClear();
  logged.length = 0;
});

describe("in hands-free voice mode, with spoken notifications and read-aloud both off", () => {
  // Fails if a worker's approval is refused as notify-off again: the owner heard only a cue.
  it("reads a worker's approval with how to answer, and a spoken 'approve' answers it", async () => {
    setVoiceModeOpen(true, "lead");
    const answer = vi.fn((_decision: string) => true);
    await readDecisionAloud("approval", "Builder needs approval to: Run npm test", "approval:worker:7", { key: "approval:worker:7", answer });
    expect(saidWords()).toEqual(["Builder needs approval to: Run npm test. Say approve or deny."]);
    expect(answerApprovalByVoice("allow")).toBe(true);
    expect(answer).toHaveBeenCalledWith("allow");
    // Answered once: a second "approve" has nothing left to answer.
    expect(answerApprovalByVoice("allow")).toBe(false);
    expect(logged.some((line) => /^speech\.notification .*what=approval .*allowedBy=voice-mode/.test(line))).toBe(true);
  });

  it("says the run's notices: an agent finished, a question, the proxy's notice", async () => {
    setVoiceModeOpen(true, "lead");
    await readNotificationAloud("finished", "Builder is done", "finished:1");
    await readNotificationAloud("question", "Builder asks: Which branch?", "question:1");
    await readNotificationAloud("proxy", "The proxy approved the merge", "proxy:1");
    expect(saidWords()).toEqual(["Builder is done.", "Builder asks: Which branch.", "The proxy approved the merge."]);
  });

  it("reads a card that needs the owner with how to answer, and 'deny' answers it", async () => {
    setVoiceModeOpen(true, "lead");
    const answer = vi.fn((_decision: string) => true);
    await readCardAloud({ token: "c1", title: "Merge mc/fix into main" }, { answer });
    expect(saidWords()).toEqual(["Merge mc/fix into main. Say approve or deny."]);
    expect(answerApprovalByVoice("deny")).toBe(true);
    expect(answer).toHaveBeenCalledWith("deny");
  });

  it("reads a card that cannot be answered by voice (a choice, a PIN) without offering it", async () => {
    setVoiceModeOpen(true, "lead");
    await readCardAloud({ token: "c2", title: "Pick a branch" });
    expect(saidWords()).toEqual(["Pick a branch."]);
    expect(answerApprovalByVoice("allow")).toBe(false);
  });

  // Fails if the proxy's work is read out card by card: the owner asked for one short line, never more.
  it("gives a card the proxy handles one short line, and no more while the proxy keeps working", async () => {
    setVoiceModeOpen(true, "lead");
    await readCardAloud({ token: "p1", title: "Run rm -rf build" }, { proxyHandles: true });
    await readCardAloud({ token: "p2", title: "Run git push" }, { proxyHandles: true });
    await sayProxyHandling("approval:worker:9");
    expect(saidWords()).toEqual([PROXY_HANDLING_LINE]);
    expect(PROXY_HANDLING_LINE).toBe("The proxy is taking care of a worker's request; I'll tell you if it needs you.");
    // A minute later, a new request gets the line again.
    await sayProxyHandling("approval:worker:10", Date.now() + 61_000);
    expect(saidWords()).toEqual([PROXY_HANDLING_LINE, PROXY_HANDLING_LINE]);
  });

  it("keeps the inbox, a linked PR's activity and updates quiet, as before", async () => {
    setVoiceModeOpen(true, "lead");
    await readNotificationAloud("inbox", "New issue", "inbox:1");
    await readNotificationAloud("update", "Watchman 2.0 is available", "update:1");
    await tick();
    expect(speak).not.toHaveBeenCalled();
  });
});

describe("with voice mode closed", () => {
  it("still follows the notification switch: off says nothing, a card is not offered", async () => {
    const answer = vi.fn(() => true);
    await readDecisionAloud("approval", "Builder needs approval to: Run npm test", "approval:worker:8", { key: "approval:worker:8", answer });
    await readCardAloud({ token: "c9", title: "Merge" }, { answer });
    await readNotificationAloud("finished", "Builder is done", "finished:9");
    expect(speak).not.toHaveBeenCalled();
    expect(answerApprovalByVoice("allow")).toBe(false);
    expect(logged.some((line) => /refusedBy=notify-off/.test(line))).toBe(true);
  });
});
